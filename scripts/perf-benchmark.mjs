#!/usr/bin/env node
/**
 * B8 Unified Performance & Resource Benchmark Runner (zero extra dependencies).
 *
 * Drives real headless Chrome/Edge over CDP against the real production build
 * (`app/Xianpu.Tauri/dist`) with opt-in `window.__XIANPU_PERF_ENABLED__ = true`.
 *
 * Usage:
 *   node scripts/perf-benchmark.mjs
 *   node scripts/perf-benchmark.mjs --out ../../artifacts/perf-before.json
 *   node scripts/perf-benchmark.mjs --check
 */

import { createRequire } from "node:module";
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePerfReport } from "./perf-eval.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const appDir = path.join(repoRoot, "app", "Xianpu.Tauri");
const distDir = path.join(appDir, "dist");

const argv = process.argv.slice(2);
let outPath = null;
let checkMode = false;
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--out" && argv[i + 1]) {
    outPath = path.resolve(argv[i + 1]);
    i += 1;
  } else if (argv[i] === "--check") {
    checkMode = true;
  }
}

if (!fs.existsSync(path.join(distDir, "index.html"))) {
  console.error(`Missing production build at ${distDir}. Run "npm --prefix app/Xianpu.Tauri run build" first.`);
  process.exit(1);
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
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error("Could not locate Chrome/Edge executable. Set CHROME_PATH.");
}

function summarize(samples) {
  if (!samples.length) return { count: 0, medianMs: 0, p95Ms: 0, maxMs: 0, meanMs: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))];
  const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
  return {
    count: samples.length,
    medianMs: Number(pick(0.5).toFixed(3)),
    p95Ms: Number(pick(0.95).toFixed(3)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(3)),
    meanMs: Number(mean.toFixed(3)),
  };
}

function createDistServer() {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    let pathname = decodeURIComponent(reqUrl.pathname);
    if (pathname === "/") pathname = "/index.html";
    const safeRel = pathname.replace(/^\/+/, "");
    const abs = path.resolve(distDir, safeRel);
    if (!abs.startsWith(distDir) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(abs).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream", "Cache-Control": "no-store" });
    fs.createReadStream(abs).pipe(res);
  });
  return {
    start: () => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`))),
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
  }
  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", (err) => reject(err));
      ws.addEventListener("message", (event) => {
        const msg = JSON.parse(String(event.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
          else res(msg.result);
        }
      });
    });
  }
  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }
  close() {
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

async function launchBrowser() {
  const exe = findBrowserExecutable();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "stringnote-perf-cdp-"));
  const proc = spawn(exe, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--mute-audio",
    "--remote-debugging-port=0", `--user-data-dir=${userDataDir}`, "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderrBuf = "";
    const timer = setTimeout(() => reject(new Error(`Chrome CDP timeout:\n${stderrBuf}`)), 15000);
    proc.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString();
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    proc.on("exit", (code) => { clearTimeout(timer); reject(new Error(`Chrome exited ${code}:\n${stderrBuf}`)); });
  });

  const browser = new CdpClient(wsUrl);
  await browser.connect();
  const versionInfo = await browser.send("Browser.getVersion");
  return {
    browser,
    browserVersion: versionInfo.product || "unknown",
    async close() {
      browser.close();
      try { proc.kill(); } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 200));
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

async function createPage(browser, { width = 1280, height = 820 } = {}) {
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
  await browser.send("Page.enable", {}, sessionId);
  await browser.send("Runtime.enable", {}, sessionId);
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width, height, deviceScaleFactor: 1, mobile: false,
  }, sessionId);
  return {
    sessionId,
    async addInitScript(source) {
      await browser.send("Page.addScriptToEvaluateOnNewDocument", { source }, sessionId);
    },
    async navigate(url) {
      await browser.send("Page.navigate", { url }, sessionId);
    },
    async evaluate(expression) {
      const res = await browser.send("Runtime.evaluate", {
        expression, awaitPromise: true, returnByValue: true,
      }, sessionId);
      if (res.exceptionDetails) {
        const text = res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Eval error";
        throw new Error(text);
      }
      return res.result?.value;
    },
    async collectGcAndHeap() {
      await browser.send("HeapProfiler.enable", {}, sessionId);
      await browser.send("HeapProfiler.collectGarbage", {}, sessionId);
      const usage = await browser.send("Runtime.getHeapUsage", {}, sessionId);
      return usage;
    },
    async dispose() {
      await browser.send("Target.closeTarget", { targetId }).catch(() => {});
    },
  };
}

function buildPerfMockTauriScript({ librarySize = 1000, lineCount = 100, withBacking = true, autoOpen = true } = {}) {
  return `(() => {
    window.__XIANPU_PERF_ENABLED__ = true;
    try {
      localStorage.setItem("stringnote:theme:v1", "light");
      localStorage.setItem("stringnote.legacyMigrationDismissed", "dismissed");
    } catch {}

    // Resource lifecycle counters for B7
    const resStats = { audioCreated: 0, audioClosed: 0, activeIntervals: new Set(), activeTimeouts: new Set(), listenerAdds: 0, listenerRemoves: 0 };
    window.__PERF_RESOURCES__ = resStats;
    for (const target of [window, document]) {
      const origAdd = target.addEventListener.bind(target);
      const origRemove = target.removeEventListener.bind(target);
      const activeSet = new Map();
      target.addEventListener = (type, listener, options) => {
        if (listener) {
          const capture = typeof options === "boolean" ? options : Boolean(options && options.capture);
          const once = Boolean(options && typeof options === "object" && options.once);
          const key = String(type) + "|" + (capture ? "1" : "0");
          if (!once) {
            let listeners = activeSet.get(key);
            if (!listeners) { listeners = new Set(); activeSet.set(key, listeners); }
            if (!listeners.has(listener)) { listeners.add(listener); resStats.listenerAdds += 1; }
          }
        }
        return origAdd(type, listener, options);
      };
      target.removeEventListener = (type, listener, options) => {
        if (listener) {
          const capture = typeof options === "boolean" ? options : Boolean(options && options.capture);
          const key = String(type) + "|" + (capture ? "1" : "0");
          const listeners = activeSet.get(key);
          if (listeners && listeners.delete(listener)) resStats.listenerRemoves += 1;
        }
        return origRemove(type, listener, options);
      };
    }
    const OrigAudioCtx = window.AudioContext || window.webkitAudioContext;
    if (OrigAudioCtx) {
      const PatchedAudioCtx = function(...args) {
        const ctx = new OrigAudioCtx(...args);
        resStats.audioCreated += 1;
        const origClose = ctx.close.bind(ctx);
        let closed = false;
        ctx.close = (...cArgs) => {
          if (!closed) { closed = true; resStats.audioClosed += 1; }
          return origClose(...cArgs);
        };
        return ctx;
      };
      PatchedAudioCtx.prototype = OrigAudioCtx.prototype;
      window.AudioContext = PatchedAudioCtx;
    }
    const origSetInterval = window.setInterval.bind(window);
    const origClearInterval = window.clearInterval.bind(window);
    window.setInterval = (...args) => { const id = origSetInterval(...args); resStats.activeIntervals.add(id); return id; };
    window.clearInterval = (id) => { resStats.activeIntervals.delete(id); return origClearInterval(id); };
    const origSetTimeout = window.setTimeout.bind(window);
    const origClearTimeout = window.clearTimeout.bind(window);
    window.setTimeout = (fn, delay, ...rest) => {
      let id = 0;
      id = origSetTimeout((...cbArgs) => { resStats.activeTimeouts.delete(id); if (typeof fn === "function") fn(...cbArgs); }, delay, ...rest);
      resStats.activeTimeouts.add(id);
      return id;
    };
    window.clearTimeout = (id) => { resStats.activeTimeouts.delete(id); return origClearTimeout(id); };

    const phrases = [
      "风穿过老街的木窗照亮了琴弦",
      "夜色落在屋檐下听见远方的回声",
      "指尖轻拨起六根弦上的微光",
      "山谷里飘过一阵细雨和木香",
    ];
    const chords = ["C", "G", "Am", "F", "Em", "Dm"];
    function makeScore(id, title, linesN) {
      const lines = Array.from({ length: linesN }, (_, i) => ({
        Text: i > 0 && i % 17 === 0 ? "" : phrases[i % phrases.length] + "（" + (i + 1) + "）",
        AltLyrics: i % 12 === 0 ? ["第二遍叠行：" + phrases[i % phrases.length]] : [],
        PartTitle: i % 20 === 0 ? "段落 " + (Math.floor(i / 20) + 1) : undefined,
        RepeatCount: i % 20 === 0 ? 2 : undefined,
        Chords: [
          { Name: chords[i % chords.length], Position: 0, BeforeChar: i % 4 === 0 },
          { Name: chords[(i + 2) % chords.length], Position: 6, BeforeChar: false },
        ],
      }));
      return {
        Title: title, Artist: "StringNote Bench", Category: "弹唱",
        OriginalKey: "C", SelectedKey: "C", Capo: "0", Bpm: 96,
        ShowTabSections: true, ChordDisplayMode: "first-diagram",
        ShowChordGuide: true, ColumnMode: 0, Favorite: false,
        CustomChordPalette: [], Lines: lines,
        TabSections: [{
          Title: "前奏", Kind: "intro", InsertAfterLineIndex: -1,
          TimeSignature: "4/4", ColumnsPerBar: 8,
          Bars: Array.from({ length: 16 }, (_, b) => ({
            Notes: [
              { Column: 0, StringIndex: b % 6, Fret: String(b % 7) },
              { Column: 4, StringIndex: (b + 1) % 6, Fret: String((b + 2) % 7) },
            ],
            ColumnMetas: [{ Column: 0, Duration: "Quarter" }, { Column: 4, Duration: "Quarter" }],
            ChordMarks: [{ Column: 0, Text: chords[b % chords.length] }],
          })),
        }],
      };
    }

    const songs = new Map();
    const summaries = [];
    const totalSongs = ${JSON.stringify(librarySize)};
    const scoreLines = ${JSON.stringify(lineCount)};
    const backingEnabled = ${JSON.stringify(withBacking)};
    for (let i = 0; i < totalSongs; i += 1) {
      const id = "song-" + String(i).padStart(4, "0");
      const title = "基准曲目 " + (i + 1);
      const hasBacking = backingEnabled && i < 4;
      summaries.push({
        id, title, artist: "StringNote Bench", category: i % 2 === 0 ? "弹唱" : "指弹",
        key: "C", capo: "0", favorite: i % 4 === 0, has_backing: hasBacking,
        backing_bytes: hasBacking ? 1024 * 1024 : null, legacy_updated_at: null,
      });
    }
    function ensureSong(id) {
      if (!songs.has(id)) {
        const idx = Number(id.replace("song-", "")) || 0;
        songs.set(id, {
          id, revision: 1,
          score: makeScore(id, "基准曲目 " + (idx + 1), scoreLines),
          backing: backingEnabled && idx < 4 ? { bpm: 96, syncOffset: 0, loopA: null, loopB: null, speedRatio: 1, trackName: "synth.wav" } : null,
          history: { step: 0, canUndo: false, canRedo: false },
        });
      }
      return songs.get(id);
    }
    if (totalSongs > 0 && ${JSON.stringify(autoOpen)}) {
      try {
        localStorage.setItem("stringnote.recentLibrary", JSON.stringify([{ id: "song-0000", title: "基准曲目 1" }]));
      } catch {}
    }

    window.__PERF_SWITCH__ = async (index) => {
      const rows = () => document.querySelectorAll(".studio-library-row");
      let target = rows()[index];
      if (target?.getAttribute("aria-current") === "true") target = rows()[(index + 1) % rows().length];
      if (!target || target.matches(":disabled")) throw Error("Switch target unavailable");
      const title = target.title.split(" · ")[0];
      const before = activeScoreId;
      const started = performance.now();
      target.click();
      while (performance.now() - started < 5000) {
        await new Promise(requestAnimationFrame);
        const selected = document.querySelector('.studio-library-row[aria-current="true"]');
        if (activeScoreId !== before && selected?.title.split(" · ")[0] === title
          && !selected.matches(":disabled") && document.querySelector("#score")?.getAttribute("aria-label") === title
          && document.querySelector('[data-lyric-slot][data-line="0"]:not(:disabled)')) {
          await new Promise(requestAnimationFrame);
          return;
        }
      }
      throw Error("Switch did not finish: " + title);
    };
    const ipcCounts = {};
    window.__PERF_IPC_COUNTS__ = ipcCounts;
    window.__PERF_RESET_IPC__ = () => { for (const k of Object.keys(ipcCounts)) delete ipcCounts[k]; };
    let activeScoreId = null;
    let activeSeq = 0;
    let backingGen = 0;
    let backingPlaying = false;
    let backingStartPerf = 0;
    let backingStartSec = 0;
    let tabGen = 0;
    let tabStartPerf = 0;
    let tabPlaying = false;
    const callbacks = new Map();
    let nextCb = 1;
    const voicingsMap = {
      C: [{ id: "c-open", frets: [null, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0] }],
      G: [{ id: "g-open", frets: [3, 2, 0, 0, 0, 3], fingers: [2, 1, 0, 0, 0, 3] }],
      Am: [{ id: "am-open", frets: [null, 0, 2, 2, 1, 0], fingers: [0, 0, 2, 3, 1, 0] }],
      F: [{ id: "f-barre", frets: [1, 3, 3, 2, 1, 1], fingers: [1, 3, 4, 2, 1, 1] }],
      Em: [{ id: "em-open", frets: [0, 2, 2, 0, 0, 0], fingers: [0, 2, 3, 0, 0, 0] }],
      Dm: [{ id: "dm-open", frets: [null, null, 0, 2, 3, 1], fingers: [0, 0, 0, 2, 3, 1] }],
    };
    const guideVisits = Array.from({ length: 16 }, (_, b) => ({
      section: 0, bar: b, start: b * 2.5, end: (b + 1) * 2.5,
      columns: [[b * 2.5, (b + 1) * 2.5, 0, 8]],
    }));

    window.__TAURI_INTERNALS__ = {
      transformCallback(fn) { const id = nextCb++; callbacks.set(id, fn); return id; },
      unregisterCallback(id) { callbacks.delete(id); },
      convertFileSrc: (p) => p,
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      async invoke(cmd, args = {}) {
        ipcCounts[cmd] = (ipcCounts[cmd] || 0) + 1;
        switch (cmd) {
          case "plugin:event|listen": return args.handler || nextCb++;
          case "plugin:event|unlisten":
          case "plugin:event|emit":
          case "plugin:window|set_title":
          case "plugin:window|show":
          case "plugin:window|set_focus":
          case "plugin:window|hide":
          case "plugin:window|close":
          case "plugin:window|is_fullscreen":
          case "plugin:window|set_fullscreen":
          case "pending_platform_open":
          case "pending_windows_exit":
          case "set_score_audition_volume":
          case "set_backing_volume":
          case "set_metronome_volume":
          case "warmup_audio_output":
          case "set_backing_click_gain":
          case "release_score_metronome":
          case "prewarm_tab_preview":
          case "set_practice_fullscreen":
          case "set_audio_muted":
          case "stop_chord_audition":
          case "audition_notes":
          case "stop_metronome":
          case "save_practice_settings":
            return null;
          case "plugin:app|version": return "2.0.12-bench";
          case "platform_capabilities":
            return { androidPractice: false, windowsShell: true, macosShell: false, desktopUpdates: false };
          case "desktop_tray_state":
          case "desktop_tray_status":
            return { supported: true, enabled: true, minimizeToTray: true, practiceFullscreen: true };
          case "tray_menu_state":
            return { metronomePlaying: false, metronomeBpm: 90, muted: false };
          case "metronome_status":
            return { playing: false, bpm: 80, beats: 4, volume: 0.7, tray_preset: false };
          case "detect_legacy_wpf_library": return null;
          case "list_library_categories":
            return totalSongs === 0 ? [] : [
              { label: "弹唱", songs: Math.ceil(totalSongs / 2), favorites: Math.ceil(totalSongs / 8), backing: backingEnabled ? 2 : 0 },
              { label: "指弹", songs: Math.floor(totalSongs / 2), favorites: Math.floor(totalSongs / 8), backing: backingEnabled ? 2 : 0 },
            ];
          case "search_library": return summaries.slice(0, 200);
          case "library_song_navigation": {
            const idx = summaries.findIndex((s) => s.id === args.currentId);
            return {
              total: summaries.length,
              position: idx >= 0 ? idx + 1 : null,
              prevId: idx > 0 ? summaries[idx - 1].id : null,
              prevTitle: idx > 0 ? summaries[idx - 1].title : null,
              nextId: idx >= 0 && idx + 1 < summaries.length ? summaries[idx + 1].id : null,
              nextTitle: idx >= 0 && idx + 1 < summaries.length ? summaries[idx + 1].title : null,
            };
          }
          case "list_library_custom_chords": return [];
          case "list_library_snapshots": return [];
          case "library_location":
            return { current: "C:\\Bench\\Library", defaultPath: "C:\\Bench\\Library", pending: null, isCustom: false };
          case "library_storage_stats":
            return { dbBytes: 65536, assetFiles: 0, assetBytes: 0, songCount: totalSongs };
          case "tone_sources":
          case "soundfont_sources":
            return [];
          case "studio_tone_state":
          case "studio_tone_status":
            return false;
          case "load_drill_progress": return { sessions: [], legacy: { speeds: [], days: [], bests: [] } };
          case "load_notebook":
          case "load_theory_notebook":
            return [];
          case "load_real_song_deck": return { songs: [] };
          case "list_real_song_tracks": return [];
          case "nearby_status": return { active: false, running: false, peers: [] };
          case "render_soundfont_notes": return new ArrayBuffer(8);
          case "active_playback_score": return { scoreId: activeScoreId, activationSeq: activeSeq, nativeEpoch: 1 };
          case "open_library_score": {
            const entry = ensureSong(args.id);
            activeScoreId = entry.id;
            activeSeq = Math.max(activeSeq, Number(args.activationSeq || activeSeq + 1));
            return { id: entry.id, revision: entry.revision, score: structuredClone(entry.score), backing: entry.backing, history: entry.history, activated: true };
          }
          case "score_chord_voicings": {
            const res = {};
            for (const name of (args.names || [])) res[name] = voicingsMap[name] || voicingsMap.C;
            return res;
          }
          case "edit_lyric": {
            const entry = ensureSong(args.id);
            entry.revision += 1;
            entry.score.Lines[args.lineIndex].Text = args.text;
            return { id: entry.id, revision: entry.revision, score: structuredClone(entry.score), backing: entry.backing, history: { step: entry.revision, canUndo: true, canRedo: false } };
          }
          case "edit_chord": {
            const entry = ensureSong(args.id);
            entry.revision += 1;
            const line = entry.score.Lines[args.lineIndex];
            if (args.edit.kind === "set") {
              line.Chords = line.Chords.filter((c) => !(c.Position === args.edit.position && Boolean(c.BeforeChar) === Boolean(args.edit.beforeChar)));
              line.Chords.push({ Name: args.edit.name, Position: args.edit.position, BeforeChar: Boolean(args.edit.beforeChar) });
            }
            return { id: entry.id, revision: entry.revision, score: structuredClone(entry.score), backing: entry.backing, history: { step: entry.revision, canUndo: true, canRedo: false } };
          }
          case "backing_duration": return 180;
          case "preview_backing_guide": return { guideVisits, guideFirstNote: 0 };
          case "begin_backing": {
            backingGen += 1;
            backingPlaying = false;
            backingStartSec = 0;
            return backingGen;
          }
          case "start_backing": {
            const req = args.request || {};
            backingGen = Number(req.generation || backingGen || 1);
            backingPlaying = !req.paused;
            backingStartPerf = performance.now();
            backingStartSec = Number(req.position || 0);
            return { duration: 180, position: backingStartSec, guideVisits, guideFirstNote: 0 };
          }
          case "backing_position": {
            const elapsed = backingPlaying ? (performance.now() - backingStartPerf) / 1000 : 0;
            return { scoreId: activeScoreId, generation: backingGen, position: (backingStartSec + elapsed) % 180, paused: !backingPlaying, finished: false };
          }
          case "seek_backing": {
            backingStartSec = Number(args.seconds || 0);
            backingStartPerf = performance.now();
            return null;
          }
          case "pause_backing": backingPlaying = !args.paused; return null;
          case "stop_backing": backingPlaying = false; return null;
          case "begin_tab_preview": {
            tabGen += 1;
            return tabGen;
          }
          case "start_tab_preview": {
            tabGen = Number(args.generation || tabGen || 1);
            tabPlaying = true;
            tabStartPerf = performance.now();
            return null;
          }
          case "tab_preview_status": {
            if (!tabPlaying) return { kind: "finished" };
            const sec = (performance.now() - tabStartPerf) / 1000;
            const col = Math.floor(sec * 8) % 8;
            const bar = Math.floor(sec * 2) % 16;
            return { kind: "playing", bar, column: col, revision: 1 };
          }
          case "stop_tab_preview": tabPlaying = false; return null;
          default:
            return null;
        }
      },
    };
  })();`;
}

function auditManifest() {
  const manifestPath = path.join(distDir, ".vite", "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const entryKey = Object.keys(manifest).find((k) => manifest[k].isEntry);
  const visited = new Set();
  const queue = entryKey ? [entryKey] : [];
  let entryJsBytes = 0;
  let entryCssBytes = 0;
  const reachableFiles = [];
  while (queue.length > 0) {
    const key = queue.shift();
    if (visited.has(key) || !manifest[key]) continue;
    visited.add(key);
    const node = manifest[key];
    if (node.file) {
      const full = path.join(distDir, node.file);
      const bytes = fs.existsSync(full) ? fs.statSync(full).size : 0;
      reachableFiles.push({ file: node.file, bytes });
      if (node.file.endsWith(".js")) entryJsBytes += bytes;
      else if (node.file.endsWith(".css")) entryCssBytes += bytes;
    }
    for (const css of node.css ?? []) {
      const full = path.join(distDir, css);
      entryCssBytes += fs.existsSync(full) ? fs.statSync(full).size : 0;
    }
    for (const imp of node.imports ?? []) queue.push(imp);
  }
  const optionalChunks = ["vendor-alphatab", "theory-studio", "share-card", "midi-export", "guitar-pro", "print-"];
  const leakedOptionalChunks = optionalChunks.filter((token) =>
    reachableFiles.some((f) => f.file.includes(token)),
  );
  // Also audit the main app chunk (loaded immediately on non-tray window launch).
  const appKey = Object.keys(manifest).find((k) => manifest[k].file?.includes("assets/app-") && manifest[k].file.endsWith(".js"));
  let appJsBytes = 0;
  const appVisited = new Set();
  const appQueue = appKey ? [appKey] : [];
  const appReachable = [];
  while (appQueue.length > 0) {
    const key = appQueue.shift();
    if (appVisited.has(key) || !manifest[key]) continue;
    appVisited.add(key);
    const node = manifest[key];
    if (node.file) {
      const full = path.join(distDir, node.file);
      const bytes = fs.existsSync(full) ? fs.statSync(full).size : 0;
      appReachable.push({ file: node.file, bytes });
      if (node.file.endsWith(".js")) appJsBytes += bytes;
    }
    for (const imp of node.imports ?? []) appQueue.push(imp);
  }
  for (const token of optionalChunks) {
    if (appReachable.some((f) => f.file.includes(token)) && !leakedOptionalChunks.includes(token)) {
      leakedOptionalChunks.push(token);
    }
  }
  let appLeakedDrillCatalog = false;
  if (appKey && manifest[appKey]?.file) {
    const appText = fs.readFileSync(path.join(distDir, manifest[appKey].file), "utf8");
    appLeakedDrillCatalog = appText.includes("spider-alt");
    if (appLeakedDrillCatalog && !leakedOptionalChunks.includes("theory-drill-presets")) {
      leakedOptionalChunks.push("theory-drill-presets");
    }
  }
  return {
    entryJsKiB: Number((entryJsBytes / 1024).toFixed(1)),
    entryCssKiB: Number((entryCssBytes / 1024).toFixed(1)),
    appJsKiB: Number((appJsBytes / 1024).toFixed(1)),
    appChunkOnlyKiB: appKey && manifest[appKey]?.file
      ? Number((fs.statSync(path.join(distDir, manifest[appKey].file)).size / 1024).toFixed(1))
      : 0,
    appLeakedDrillCatalog,
    reachableCount: reachableFiles.length,
    leakedOptionalChunks,
  };
}

async function measureStartupMode(browser, baseUrl, modeConfig, runs = 5) {
  const times = [];
  const dclTimes = [];
  const ipcCounts = [];
  for (let i = 0; i < runs; i += 1) {
    const page = await createPage(browser);
    try {
      await page.addInitScript(buildPerfMockTauriScript(modeConfig.mock));
      const t0 = performance.now();
      await page.navigate(`${baseUrl}${modeConfig.path}`);
      const ready = await page.evaluate(`new Promise((resolve, reject) => {
        const deadline = performance.now() + 12000;
        const poll = () => {
          const el = document.querySelector(${JSON.stringify(modeConfig.selector)});
          if (el) {
            const nav = performance.getEntriesByType("navigation")[0];
            const perf = window.__XIANPU_PERF_API__?.snapshot();
            const totalIpc = Object.values(window.__PERF_IPC_COUNTS__ || {}).reduce((a, b) => a + b, 0);
            resolve({
              dclMs: nav ? Number(nav.domContentLoadedEventEnd.toFixed(2)) : 0,
              startupMarks: perf?.startupMarks || {},
              totalIpc,
            });
            return;
          }
          if (performance.now() > deadline) { reject(new Error("Startup timeout waiting for " + ${JSON.stringify(modeConfig.selector)})); return; }
          requestAnimationFrame(poll);
        };
        poll();
      })`);
      times.push(Number((performance.now() - t0).toFixed(2)));
      dclTimes.push(ready.dclMs);
      ipcCounts.push(ready.totalIpc);
    } finally {
      await page.dispose();
    }
  }
  const sorted = [...times].sort((a, b) => a - b);
  return {
    runsMs: times,
    medianMs: sorted[Math.floor(sorted.length / 2)],
    dclMedianMs: [...dclTimes].sort((a, b) => a - b)[Math.floor(dclTimes.length / 2)],
    initialIpcCount: ipcCounts[0],
  };
}

async function runB1B3B4B7(browser, baseUrl) {
  const page = await createPage(browser);
  try {
    await page.addInitScript(buildPerfMockTauriScript({ librarySize: 1000, lineCount: 100, withBacking: true, autoOpen: true }));
    await page.navigate(`${baseUrl}/`);
    await page.evaluate(`new Promise((resolve, reject) => {
      const deadline = performance.now() + 15000;
      const poll = () => {
        if (document.querySelector('[data-lyric-slot][data-line="0"]') && document.querySelectorAll('.studio-library-row').length > 0) {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
          return;
        }
        if (performance.now() > deadline) reject(new Error("Main workspace did not become interactive"));
        else requestAnimationFrame(poll);
      };
      poll();
    })`);

    // 1. B1: Lyric typing (30 warmed keystrokes + IME composition commit)
    const lyricTyping = await page.evaluate(`(async () => {
      const slot = document.querySelector('[data-lyric-slot][data-line="0"][data-position="0"]');
      slot.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const input = document.querySelector('.paper-lyric-editor input, .paper-lyric-inline input, input[aria-label*="歌词"]');
      if (!input) throw new Error("Inline lyric input not found");
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
      // Warmup 3
      for (let w = 0; w < 3; w += 1) {
        setter.call(input, input.value + "预");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await nextFrame();
      }
      window.__XIANPU_PERF_API__.reset();
      window.__PERF_RESET_IPC__();
      const times = [];
      for (let i = 0; i < 30; i += 1) {
        const t0 = performance.now();
        setter.call(input, "基准输入测试歌词" + i);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await nextFrame();
        times.push(performance.now() - t0);
      }
      // IME composition commit
      const tIme = performance.now();
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "汉" }));
      setter.call(input, "基准输入测试歌词汉字");
      input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "汉字" }));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await nextFrame();
      const imeCommitMs = Number((performance.now() - tIme).toFixed(3));
      const snap = window.__XIANPU_PERF_API__.snapshot();
      const ipc = { ...window.__PERF_IPC_COUNTS__ };
      // Commit edit via real form submit and wait until inline overlay closes
      const lyricForm = input.closest("form");
      if (lyricForm) lyricForm.requestSubmit();
      else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      const closeDeadline = performance.now() + 3000;
      while (performance.now() < closeDeadline && document.querySelector('input[aria-label*="歌词"]')) {
        await nextFrame();
      }
      await new Promise((r) => setTimeout(r, 40));
      return { times, imeCommitMs, commits: snap.commits, ipc };
    })()`);

    // 2. B1: Real chord insertion (30 warmed operations through PaperChordPicker + edit_chord IPC)
    const chordInsert = await page.evaluate(`(async () => {
      const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      const chordPool = ["C", "G", "Am", "F", "Dm", "Em"];
      const runOne = async (idx) => {
        const slots = document.querySelectorAll('[data-lyric-slot][data-line="1"]');
        const target = slots[2 + (idx % Math.min(slots.length - 2, 5))];
        target.click();
        let form = null;
        for (let k = 0; k < 20 && !form; k += 1) {
          await nextFrame();
          form = document.querySelector('form[aria-label="谱面和弦"]');
        }
        if (!form) throw new Error("Chord picker form did not open");
        const input = form.querySelector("input");
        const desired = chordPool[idx % chordPool.length];
        if (input) {
          setter.call(input, desired);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          await nextFrame();
        }
        const beforeCount = window.__PERF_IPC_COUNTS__.edit_chord || 0;
        const t0 = performance.now();
        form.requestSubmit();
        const deadline = performance.now() + 3000;
        while (performance.now() < deadline) {
          await nextFrame();
          const marker = Array.from(document.querySelectorAll('[data-chord-line="1"]')).find(el =>
            el.dataset.chordPosition === target.dataset.position && el.getAttribute("aria-label")?.startsWith(desired + " "));
          if (marker && !form.isConnected && window.__PERF_IPC_COUNTS__.edit_chord === beforeCount + 1) {
            await nextFrame();
            return performance.now() - t0;
          }
        }
        throw Error("Chord not committed at " + target.dataset.position + ": " + desired);
      };
      for (let w = 0; w < 3; w += 1) await runOne(w);
      window.__XIANPU_PERF_API__.reset();
      window.__PERF_RESET_IPC__();
      const times = [];
      for (let i = 0; i < 30; i += 1) {
        times.push(await runOne(i));
      }
      const snap = window.__XIANPU_PERF_API__.snapshot();
      const ipc = { ...window.__PERF_IPC_COUNTS__ };
      if ((ipc.edit_chord || 0) < 30) throw new Error("Chord insert benchmark did not persist 30 edit_chord calls: " + JSON.stringify(ipc));
      return { times, commits: snap.commits, ipc };
    })()`);

    // 3. B1 + B4: Normal song switch (30 warmed switches)
    const songSwitch = await page.evaluate(`(async () => {
      const rows = Array.from(document.querySelectorAll(".studio-library-row"));
      if (rows.length < 3) throw new Error("Need >= 3 library rows");
      const switchTo = window.__PERF_SWITCH__;
      for (let w = 0; w < 3; w += 1) await switchTo(w % 2);
      window.__XIANPU_PERF_API__.reset();
      window.__PERF_RESET_IPC__();
      const times = [];
      for (let i = 0; i < 30; i += 1) {
        const t0 = performance.now();
        await switchTo(i % 2);
        times.push(performance.now() - t0);
      }
      const snap = window.__XIANPU_PERF_API__.snapshot();
      const ipc = { ...window.__PERF_IPC_COUNTS__ };
      return { times, commits: snap.commits, ipc };
    })()`);

    // 4. B1 + B3: Practice mode steady backing playback follow (2.5s real rAF) & seek drag
    const playbackAndSeek = await page.evaluate(`(async () => {
      // Ensure song-0000 (with backing) is active
      document.querySelectorAll(".studio-library-row")[0].click();
      await new Promise((r) => setTimeout(r, 120));
      const practiceBtn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "练琴");
      if (!practiceBtn) throw new Error("Practice mode button not found");
      practiceBtn.click();
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline && !document.getElementById("backing-play")) {
        await new Promise((r) => setTimeout(r, 40));
      }
      const playBtn = document.getElementById("backing-play");
      if (!playBtn) throw new Error("Backing play button not found");
      playBtn.click();
      await new Promise((r) => setTimeout(r, 250));

      window.__XIANPU_PERF_API__.reset();
      window.__PERF_RESET_IPC__();
      const frameDeltas = [];
      const tStart = performance.now();
      await new Promise((resolve) => {
        let prev = performance.now();
        const step = (now) => {
          frameDeltas.push(now - prev);
          prev = now;
          if (now - tStart >= 2200) { resolve(); return; }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      const elapsedSec = (performance.now() - tStart) / 1000;
      const playSnap = window.__XIANPU_PERF_API__.snapshot();
      const playIpc = { ...window.__PERF_IPC_COUNTS__ };

      // Stop backing, switch to Compose to select song-0005 (no backing, has TAB section), then return to Practice to measure TAB preview playhead IPC rate (B3)
      document.getElementById("backing-stop")?.click();
      await new Promise((r) => setTimeout(r, 120));

      const composeNavBtn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "写谱");
      composeNavBtn?.click();
      await new Promise((r) => setTimeout(r, 140));
      await window.__PERF_SWITCH__(5);
      const practiceNavBtn2 = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "练琴");
      practiceNavBtn2?.click();
      await new Promise((r) => setTimeout(r, 160));
      let tabPreviewIpcPerSec = 0;
      const tabModeBtn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "六线谱");
      tabModeBtn?.click();
      await new Promise((r) => setTimeout(r, 100));
      const tabPlayBtn = document.querySelector(".practice-dock-play");
      if (tabPlayBtn) {
        window.__PERF_RESET_IPC__();
        tabPlayBtn.click();
        const tTab0 = performance.now();
        await new Promise((r) => setTimeout(r, 1200));
        const tabSec = (performance.now() - tTab0) / 1000;
        const tabCalls = window.__PERF_IPC_COUNTS__.tab_preview_status || 0;
        tabPreviewIpcPerSec = Number((tabCalls / Math.max(0.1, tabSec)).toFixed(2));
        tabPlayBtn.click();
        await new Promise((r) => setTimeout(r, 120));
      }

      // Switch back to Compose & measure lazy Settings + TheoryStudio first-open latencies (B5)
      const settingsBtn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "设置" || b.getAttribute("aria-label")?.includes("设置"));
      const tSet0 = performance.now();
      if (!settingsBtn) throw Error("Missing settings entry");
      settingsBtn.click();
      const setDeadline = performance.now() + 5000;
      while (performance.now() < setDeadline && !document.body.textContent?.includes("返回工作区")) {
        await new Promise((r) => requestAnimationFrame(r));
      }
      if (!document.body.textContent?.includes("返回工作区")) throw Error("Settings did not open");
      const settingsFirstOpenMs = Number((performance.now() - tSet0).toFixed(2));
      const backBtn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("返回工作区"));
      backBtn?.click();
      await new Promise((r) => setTimeout(r, 80));

      // Lazy first-open of TheoryStudio ("练功")
      const drillNavBtn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "练功");
      let theoryFirstOpenMs = 0;
      if (!drillNavBtn) throw Error("Missing drill entry");
      {
        const tTh0 = performance.now();
        drillNavBtn.click();
        const thDeadline = performance.now() + 8000;
        while (performance.now() < thDeadline && !document.querySelector(".theory-studio, .drill-stage, .theory-drill-root, [data-theory-studio]") && !document.body.textContent?.includes("开始练功")) {
          await new Promise((r) => requestAnimationFrame(r));
        }
        if (performance.now() >= thDeadline) throw Error("Drill did not open");
        theoryFirstOpenMs = Number((performance.now() - tTh0).toFixed(2));
        await new Promise((r) => setTimeout(r, 100));
      }

      // Return to Compose mode
      const composeBtn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === "写谱");
      composeBtn?.click();
      await new Promise((r) => setTimeout(r, 120));

      return {
        frameDeltas,
        elapsedSec,
        commits: playSnap.commits,
        ipc: playIpc,
        tabPreviewIpcPerSec,
        settingsFirstOpenMs,
        theoryFirstOpenMs,
      };
    })()`);

    const idleBaseline = await page.evaluate(`({
      intervals: window.__PERF_RESOURCES__.activeIntervals.size,
      listeners: window.__PERF_RESOURCES__.listenerAdds - window.__PERF_RESOURCES__.listenerRemoves,
    })`);
    const idleBaselineIntervals = idleBaseline.intervals;
    // 5. B7: Two rounds of 100 song switches + dialog/mode/drill open-close exercise with GC + resource sampling every 10 switches
    const runSwitchRound = async () => {
      // Exercise dialogs + mode transitions (Settings -> Compose, TheoryStudio -> Compose, Shortcuts -> Escape)
      await page.evaluate(`(async () => {
        const findBtn = (txt) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === txt);
        findBtn("练功")?.click();
        await new Promise((r) => setTimeout(r, 120));
        findBtn("写谱")?.click();
        await new Promise((r) => setTimeout(r, 100));
        findBtn("设置")?.click();
        await new Promise((r) => setTimeout(r, 80));
        Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("返回工作区"))?.click();
        await new Promise((r) => setTimeout(r, 80));
        findBtn("快捷键")?.click();
        await new Promise((r) => setTimeout(r, 80));
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await new Promise((r) => setTimeout(r, 80));
      })()`);
      const samples = [];
      let completedSwitches = 0;
      for (let batch = 0; batch < 10; batch += 1) {
        completedSwitches += await page.evaluate(`(async () => {
          const rows = document.querySelectorAll(".studio-library-row");
          let completed = 0;
          const mod = Math.min(rows.length, 20);
          for (let k = 0; k < 10; k += 1) {
            const idx = (${batch} * 10 + k) % mod;
            await window.__PERF_SWITCH__(idx);
            completed++;
          }
          return completed;
        })()`);
        const heap = await page.collectGcAndHeap();
        samples.push({ switches: completedSwitches, usedSize: heap.usedSize });
      }
      await new Promise((r) => setTimeout(r, 200));
      const settledHeap = await page.collectGcAndHeap();
      const res = await page.evaluate(`({
        audioCreated: window.__PERF_RESOURCES__.audioCreated,
        audioClosed: window.__PERF_RESOURCES__.audioClosed,
        activeIntervals: window.__PERF_RESOURCES__.activeIntervals.size,
        activeTimeouts: window.__PERF_RESOURCES__.activeTimeouts.size,
        activeListeners: window.__PERF_RESOURCES__.listenerAdds - window.__PERF_RESOURCES__.listenerRemoves,
        canvasNodes: document.querySelectorAll("canvas").length,
      })`);
      return { samples, completedSwitches, settledHeapBytes: settledHeap.usedSize, resources: res };
    };

    const round1 = await runSwitchRound();
    const round2 = await runSwitchRound();

    const longFrames = playbackAndSeek.frameDeltas.filter((d) => d > 20).length;
    const droppedFrames = playbackAndSeek.frameDeltas.filter((d) => d > 33.4).length;
    const backingPosCalls = playbackAndSeek.ipc.backing_position || 0;

    return {
      b1: {
        lyricTyping: {
          timing: summarize(lyricTyping.times),
          imeCommitMs: lyricTyping.imeCommitMs,
          commits: lyricTyping.commits,
          ipc: lyricTyping.ipc,
        },
        chordInsert: {
          timing: summarize(chordInsert.times),
          commits: chordInsert.commits,
          ipc: chordInsert.ipc,
        },
        songSwitch: {
          timing: summarize(songSwitch.times),
          commits: songSwitch.commits,
          ipc: songSwitch.ipc,
          searchLibraryCallsPerSwitch: Number(((songSwitch.ipc.search_library || 0) / 30).toFixed(3)),
        },
        playbackFollow: {
          frameTiming: summarize(playbackAndSeek.frameDeltas),
          longFrames,
          droppedFrames,
          commits: playbackAndSeek.commits,
          ipc: playbackAndSeek.ipc,
        },
      },
      b3: {
        backingIpcPerSec: Number((backingPosCalls / Math.max(0.1, playbackAndSeek.elapsedSec)).toFixed(2)),
        tabPreviewIpcPerSec: playbackAndSeek.tabPreviewIpcPerSec,
      },
      settingsFirstOpenMs: playbackAndSeek.settingsFirstOpenMs,
      theoryFirstOpenMs: playbackAndSeek.theoryFirstOpenMs,
      b7: {
        idleBaselineIntervals,
        idleBaselineListeners: idleBaseline.listeners,
        round1,
        round2,
        round1HeapBytes: round1.settledHeapBytes,
        round2HeapBytes: round2.settledHeapBytes,
        leakedAudioContexts: round2.resources.audioCreated - round2.resources.audioClosed,
        leakedIntervals: Math.max(0, round2.resources.activeIntervals - idleBaselineIntervals),
        leakedListeners: Math.max(0, round2.resources.activeListeners - round1.resources.activeListeners),
        activeIntervalsAfterSettle: round2.resources.activeIntervals,
        activeListenersAfterSettle: round2.resources.activeListeners,
        canvasNodesAfterSettle: round2.resources.canvasNodes,
      },
    };
  } finally {
    await page.dispose();
  }
}

async function runB2BrowserLayout(browser) {
  const { buildSync } = createRequire(path.join(appDir, "package.json"))("esbuild");
  const bundle = buildSync({
    entryPoints: [path.join(appDir, "tests", "perf-browser-bundle.ts")],
    platform: "browser",
    format: "iife",
    globalName: "perfLayoutBench",
    bundle: true,
    write: false,
    minify: true,
  });
  const page = await createPage(browser);
  try {
    return await page.evaluate(`${bundle.outputFiles[0].text}\nperfLayoutBench.runBrowserLayoutBenchmark()`);
  } finally {
    await page.dispose();
  }
}

async function main() {
  const commit = (() => {
    try { return execSync("git rev-parse --short HEAD", { cwd: repoRoot }).toString().trim(); }
    catch { return "unknown"; }
  })();
  const server = createDistServer();
  const baseUrl = await server.start();
  const launched = await launchBrowser();
  try {
    const manifestAudit = auditManifest();
    const startupEmpty = await measureStartupMode(launched.browser, baseUrl, {
      path: "/", selector: "#studio-library", mock: { librarySize: 0, lineCount: 100, withBacking: false, autoOpen: false },
    }, 5);
    const startupPopulated = await measureStartupMode(launched.browser, baseUrl, {
      path: "/", selector: '[data-lyric-slot][data-line="0"]', mock: { librarySize: 1000, lineCount: 100, withBacking: true, autoOpen: true },
    }, 5);
    const startupTray = await measureStartupMode(launched.browser, baseUrl, {
      path: "/?tray=1", selector: "button", mock: { librarySize: 0, lineCount: 100, withBacking: false, autoOpen: false },
    }, 5);

    const b2 = await runB2BrowserLayout(launched.browser);
    const interactive = await runB1B3B4B7(launched.browser, baseUrl);

    const report = {
      meta: {
        timestamp: new Date().toISOString(),
        commit,
        platform: process.platform,
        arch: process.arch,
        cpu: os.cpus()[0]?.model || "unknown",
        cpus: os.cpus().length,
        ramGiB: Number((os.totalmem() / (1024 ** 3)).toFixed(1)),
        nodeVersion: process.version,
        browserVersion: launched.browserVersion,
        buildMode: "production",
        viewport: "1280x820",
        zoom: 100,
      },
      b1: interactive.b1,
      b2,
      b3: interactive.b3,
      b5: {
        ...manifestAudit,
        startupEmpty,
        startupPopulated,
        startupTray,
        settingsFirstOpenMs: interactive.settingsFirstOpenMs,
        theoryFirstOpenMs: interactive.theoryFirstOpenMs,
      },
      b7: interactive.b7,
      latencies: {
        lyricInputP95Ms: interactive.b1.lyricTyping.timing.p95Ms,
        chordInsertP95Ms: interactive.b1.chordInsert.timing.p95Ms,
        songSwitchP95Ms: interactive.b1.songSwitch.timing.p95Ms,
        layout500ColdMedianMs: b2.coldFirstOpen["500lines"].medianMs,
        layout1000ColdMedianMs: b2.coldFirstOpen["1000lines"].medianMs,
        startupPopulatedMedianMs: startupPopulated.medianMs,
      },
    };

    const defaultBaselinePath = path.join(repoRoot, "scripts", "perf-baseline.json");
    const baseline = fs.existsSync(defaultBaselinePath)
      ? JSON.parse(fs.readFileSync(defaultBaselinePath, "utf8"))
      : null;
    const evaluation = evaluatePerfReport(report, { baseline });
    const output = { ...report, evaluation };
    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(output, null, 2), "utf8");
    }

    console.log("=== B8 PERF BENCHMARK SUMMARY ===");
    console.log(`Commit: ${commit} | Browser: ${launched.browserVersion} | Viewport: 1280x820`);
    console.log(`B1 Lyric typing (30x): median=${report.b1.lyricTyping.timing.medianMs}ms p95=${report.b1.lyricTyping.timing.p95Ms}ms IME=${report.b1.lyricTyping.imeCommitMs}ms`);
    console.log(`   Typing commits:`, JSON.stringify(Object.fromEntries(Object.entries(report.b1.lyricTyping.commits).map(([k, v]) => [k, v.updates]))));
    console.log(`B1 Chord insert (30x, edit_chord=${report.b1.chordInsert.ipc.edit_chord || 0}): median=${report.b1.chordInsert.timing.medianMs}ms p95=${report.b1.chordInsert.timing.p95Ms}ms`);
    console.log(`   Chord commits:`, JSON.stringify(Object.fromEntries(Object.entries(report.b1.chordInsert.commits).map(([k, v]) => [k, v.updates]))));
    console.log(`B1 Song switch (30x): median=${report.b1.songSwitch.timing.medianMs}ms p95=${report.b1.songSwitch.timing.p95Ms}ms search_library/switch=${report.b1.songSwitch.searchLibraryCallsPerSwitch}`);
    console.log(`B1 Playback follow: frame median=${report.b1.playbackFollow.frameTiming.medianMs}ms p95=${report.b1.playbackFollow.frameTiming.p95Ms}ms long(>20ms)=${report.b1.playbackFollow.longFrames} dropped(>33ms)=${report.b1.playbackFollow.droppedFrames}`);
    console.log(`   Playback commits:`, JSON.stringify(Object.fromEntries(Object.entries(report.b1.playbackFollow.commits).map(([k, v]) => [k, v.updates]))));
    console.log(`B2 Cold layout (real fonts): 100L=${b2.coldFirstOpen["100lines"].medianMs}ms (${b2.coldFirstOpen["100lines"].measureTextCalls} calls) | 500L=${b2.coldFirstOpen["500lines"].medianMs}ms (${b2.coldFirstOpen["500lines"].measureTextCalls} calls) | 1000L=${b2.coldFirstOpen["1000lines"].medianMs}ms (${b2.coldFirstOpen["1000lines"].measureTextCalls} calls)`);
    console.log(`B2 500L incremental edits: firstLine=${b2.incrementalEdits["500lines"].editFirstLine.timing.p95Ms}ms (reuse=${(b2.incrementalEdits["500lines"].editFirstLine.cacheHitRatio * 100).toFixed(1)}%) | lastLine=${b2.incrementalEdits["500lines"].editLastLine.timing.p95Ms}ms`);
    console.log(`B3 Backing IPC/sec: ${report.b3.backingIpcPerSec}/s | TabPreview IPC/sec: ${report.b3.tabPreviewIpcPerSec}/s`);
    console.log(`B5 Startup median (5x): empty=${startupEmpty.medianMs}ms populated=${startupPopulated.medianMs}ms tray=${startupTray.medianMs}ms | entryJS=${manifestAudit.entryJsKiB}KiB appChunk=${manifestAudit.appChunkOnlyKiB}KiB leaked=${manifestAudit.leakedOptionalChunks.length} | lazyOpen: settings=${report.b5.settingsFirstOpenMs}ms theory=${report.b5.theoryFirstOpenMs}ms`);
    console.log(`B7 2x100 switches + dialogs/modes settled heap: R1=${(report.b7.round1HeapBytes / 1048576).toFixed(2)}MiB -> R2=${(report.b7.round2HeapBytes / 1048576).toFixed(2)}MiB | audioLeak=${report.b7.leakedAudioContexts} intervalLeak=${report.b7.leakedIntervals} listenerDelta(R2-R1)=${report.b7.leakedListeners} canvas=${report.b7.canvasNodesAfterSettle}`);
    console.log(`Evaluation structural failures (${evaluation.structuralFailures.length}):`);
    for (const f of evaluation.structuralFailures) {
      console.log(`  FAIL [${f.id}] ${f.detail}`);
    }
    for (const warning of evaluation.latencyWarnings) console.warn("  WARN " + warning.detail);
    const strict = argv.includes("--strict-perf");
    if (((checkMode || strict) && !evaluation.passed) || (strict && evaluation.latencyWarnings.length)) process.exitCode = 1;
  } finally {
    await launched.close();
    await server.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
