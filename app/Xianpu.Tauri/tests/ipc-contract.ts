import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  ACTIVATION_SEQ_HEADER,
  SCORE_ID_HEADER,
  SCORE_REVISION_HEADER,
  activationHeaders,
  attachBackingHeaders,
  buildAttachBackingFrame,
  buildDeckBridgeFrame,
  buildLyricsUploadFrame,
  encodeBinaryBase64Payload,
  type DeckBridgeHeader,
} from "../src/api/binary-framing";
import {
  IPC_ERROR_CODES,
  NativeCommandError,
  buildEditScoreHeaderArgs,
  buildMoveScoreHistoryArgs,
  buildPrewarmTabPreviewArgs,
  buildSavePracticeSettingsArgs,
  buildStartBackingArgs,
  buildStartTabPreviewArgs,
  formatIpcErrorMessage,
  isKnownIpcErrorCode,
  normalizeIpcError,
  type ActiveScoreSnapshot,
  type BackingGuidePreviewResponse,
  type BackingPositionResponse,
  type BackingStartResponse,
  type HeaderScoreState,
  type LegacyBackingImportResult,
  type LegacyLibraryImportResult,
  type LibraryRestoreBackupResult,
  type LibraryRestoreSnapshotResult,
  type LibraryScoreMeta,
  type LibrarySummary,
  type MetronomeStatus,
  type OpenScore,
  type SavePracticeSettingsResponse,
  type ScoreState,
  type SongNavigation,
  type TabPreviewStatus,
} from "../src/api/ipc-types";
import type { ScoreCommands } from "../src/api/score-types";
import type { Score } from "../src/score";

function resolveAppRoot(): string {
  return existsSync(path.join(process.cwd(), "tests/ipc-contract-fixtures.json"))
    ? process.cwd()
    : path.join(process.cwd(), "app/Xianpu.Tauri");
}

function loadFixture() {
  const fixturePath = path.join(resolveAppRoot(), "tests/ipc-contract-fixtures.json");
  return JSON.parse(readFileSync(fixturePath, "utf8"));
}

function testTsRequestBuildersMatchSharedFixture() {
  const fixture = loadFixture();
  const reqs = fixture.tsRequests;

  // 1. Pilot: edit_score_header
  const builtHeaders = [
    buildEditScoreHeaderArgs({ id: "song-1", revision: 2 }, { kind: "originalKey", value: "F#" }),
    buildEditScoreHeaderArgs({ id: "song-1", revision: 2 }, { kind: "selectedKey", value: "" }),
    buildEditScoreHeaderArgs({ id: "song-1", revision: 2 }, { kind: "capo", fret: 0 }),
    buildEditScoreHeaderArgs({ id: "song-1", revision: 2 }, { kind: "capo", fret: 12 }),
    buildEditScoreHeaderArgs({ id: "song-1", revision: 2 }, { kind: "bpm", value: 92 }),
    buildEditScoreHeaderArgs({ id: "song-1", revision: 2 }, { kind: "bpm", value: 0 }),
  ];
  assert.deepEqual(builtHeaders, reqs.editScoreHeader);

  // 2. Pilot: move_score_history (undo / redo)
  const builtHistory = [
    buildMoveScoreHistoryArgs({ id: "song-1", revision: 3 }, "undo"),
    buildMoveScoreHistoryArgs({ id: "song-1", revision: 2 }, "redo"),
  ];
  assert.deepEqual(builtHistory, reqs.moveScoreHistory);

  // 3. Pilot: save_practice_settings
  const builtPractice = [
    buildSavePracticeSettingsArgs({
      id: "song-1",
      revision: 4,
      bpm: 96,
      syncOffset: 0.75,
      loopRange: [1.5, 9.25],
      speedRatio: 0.85,
    }),
    buildSavePracticeSettingsArgs({
      id: "song-1",
      revision: 5,
      bpm: 80,
      syncOffset: 0,
      loopRange: null,
      speedRatio: null,
    }),
  ];
  assert.deepEqual(builtPractice, reqs.savePracticeSettings);

  // 4. Playback: start_backing, start_tab_preview, prewarm_tab_preview
  const builtBackingStarts = [
    buildStartBackingArgs({
      generation: 7,
      speed: 0.75,
      loopRange: [0.5, 3.5],
      volume: 0.5,
      sync: {
        bpm: 92,
        offset: 0.25,
        click: [4, 0.5],
        guide: {
          scoreId: "song-1",
          revision: 4,
          section: null,
          tone: "electric",
        },
      },
      paused: false,
      position: 0.5,
    }),
    buildStartBackingArgs({
      generation: 8,
      speed: 1,
      loopRange: null,
      volume: 1,
      sync: null,
      paused: true,
      position: null,
    }),
  ];
  assert.deepEqual(builtBackingStarts, reqs.backingStartRequests);

  const builtTabPreviews = [
    buildStartTabPreviewArgs(3, {
      id: "song-1",
      revision: 4,
      section: 0,
      bpm: 100,
      tone: "steel",
      loopBars: [0, 3],
      countIn: true,
      fromEditor: true,
      editorSession: "session-1",
      clickVolume: 0.5,
      startBar: 1,
    }),
    buildStartTabPreviewArgs(4, {
      id: "song-1",
      revision: 4,
      section: 0,
      bpm: 80,
      tone: null,
      loopBars: null,
      countIn: null,
      fromEditor: null,
      editorSession: null,
      clickVolume: null,
      startBar: null,
    }),
  ];
  assert.deepEqual(builtTabPreviews, reqs.startTabPreviewRequests);

  const builtPrewarm = buildPrewarmTabPreviewArgs({
    id: "song-1",
    revision: 4,
    section: 0,
    bpm: 80,
    tone: "overdrive",
  });
  assert.deepEqual(builtPrewarm, reqs.prewarmTabPreview);

  // 5. Compile-time + runtime guard for edit_lyric.alternate: string | null
  const editLyricNull: ScoreCommands["edit_lyric"] = { lineIndex: 0, text: "等待我", alternate: null };
  const editLyricStr: ScoreCommands["edit_lyric"] = { lineIndex: 0, text: "等待我", alternate: "第二遍歌词" };
  assert.equal(editLyricNull.alternate, reqs.editLyric[0].alternate);
  assert.equal(editLyricStr.alternate, reqs.editLyric[1].alternate);
}

function testBinaryFramingAndHeadersMatchRust() {
  const fixture = loadFixture();
  const bin = fixture.binaryContracts;

  // 1. x-activation-seq header contract
  assert.equal(ACTIVATION_SEQ_HEADER, bin.activationSeq.headerName);
  assert.equal(activationHeaders(undefined), undefined);
  assert.deepEqual(activationHeaders(bin.activationSeq.seq), {
    [ACTIVATION_SEQ_HEADER]: bin.activationSeq.headerValue,
  });
  assert.throws(() => activationHeaders(-1), /曲谱切换序号无效/);
  assert.throws(() => activationHeaders(1.5), /曲谱切换序号无效/);

  // 2. attach_backing headers + NUL frame + Android base64 envelope
  assert.equal(SCORE_ID_HEADER, bin.attachBacking.idHeader);
  assert.equal(SCORE_REVISION_HEADER, bin.attachBacking.revisionHeader);
  const attachHeaders = attachBackingHeaders(bin.attachBacking.target);
  assert.deepEqual(attachHeaders, {
    "x-score-id": "song-42",
    "x-score-revision": "9",
  });
  const body = Uint8Array.from(bin.attachBacking.bodyBytes);
  const frame = buildAttachBackingFrame(bin.attachBacking.filename, body);
  const androidEnvelope = encodeBinaryBase64Payload(frame);
  assert.equal(androidEnvelope.binaryBase64, bin.attachBacking.androidBase64);

  // 3. import_lyrics NUL-sanitized title + body frame
  const lyricBody = Uint8Array.from(bin.importLyrics.bodyBytes);
  const lyricFrame = buildLyricsUploadFrame(bin.importLyrics.titleWithNull, lyricBody);
  const sep = lyricFrame.indexOf(0);
  assert.ok(sep > 0);
  assert.equal(new TextDecoder().decode(lyricFrame.subarray(0, sep)), bin.importLyrics.sanitizedTitle);
  assert.deepEqual([...lyricFrame.subarray(sep + 1)], bin.importLyrics.bodyBytes);

  // 4. bind_deck_track JSON-NUL-audio frame
  const deckHeader: DeckBridgeHeader = bin.bindDeckTrack.header;
  const deckBody = Uint8Array.from(bin.bindDeckTrack.bodyBytes);
  const deckFrame = buildDeckBridgeFrame(deckHeader, deckBody);
  const deckSep = deckFrame.indexOf(0);
  assert.ok(deckSep > 0);
  const parsedHeader = JSON.parse(new TextDecoder().decode(deckFrame.subarray(0, deckSep)));
  assert.deepEqual(parsedHeader, bin.bindDeckTrack.header);
  assert.deepEqual([...deckFrame.subarray(deckSep + 1)], bin.bindDeckTrack.bodyBytes);
}

function testTsConsumesAllRustSerializedResponses() {
  const fixture = loadFixture();
  const res = fixture.rustResponses;

  const imported: OpenScore = res.importedScore;
  assert.equal(imported.id, "song-1");
  assert.equal(imported.activated, true);
  assert.equal(imported.backing?.bpm, 92);
  assert.equal(imported.backing?.speedRatio, 0.85);
  assert.equal(imported.backing?.trackName, "demo.wav");

  const headerWithBacking: HeaderScoreState = res.headerScoreStateWithBacking;
  assert.equal(headerWithBacking.revision, 3);
  assert.equal(headerWithBacking.backing?.loopA, null);
  assert.equal(headerWithBacking.backing?.speedRatio, null);

  const headerWithoutBacking: HeaderScoreState = res.headerScoreStateWithoutBacking;
  assert.equal(headerWithoutBacking.backing, null);
  assert.equal(headerWithoutBacking.history.canRedo, true);

  const scoreState: ScoreState = res.scoreState;
  assert.equal("backing" in scoreState, false, "plain ScoreState omits backing key");

  const savedSettings: SavePracticeSettingsResponse = res.savePracticeSettings;
  assert.equal(savedSettings[0], 5);
  assert.equal(savedSettings[1].bpm, 96);
  assert.equal(savedSettings[1].speedRatio, 0.75);

  const snapshot: ActiveScoreSnapshot = res.activeScoreSnapshot;
  assert.equal(snapshot.scoreId, "song-1");
  assert.equal(snapshot.activationSeq, 7);
  assert.equal(snapshot.nativeEpoch, 3);

  const backingStart: BackingStartResponse = res.backingStart;
  assert.equal(backingStart.duration, 180.5);
  assert.equal(backingStart.guideVisits.length, 1);
  assert.equal(backingStart.guideFirstNote, 0.5);

  const backingPos: BackingPositionResponse = res.backingPosition;
  assert.equal(backingPos.scoreId, "song-1");
  assert.equal(backingPos.generation, 4);
  assert.equal(backingPos.paused, true);

  const guidePreview: BackingGuidePreviewResponse = res.backingGuidePreview;
  assert.equal(guidePreview.guideFirstNote, null);
  assert.equal(guidePreview.guideVisits[0].bar, 1);

  const tabVariants: TabPreviewStatus[] = res.tabPreviewStatusVariants;
  assert.deepEqual(tabVariants.map((s) => s.kind), ["countIn", "playing", "paused", "finished"]);
  assert.equal(tabVariants[0].kind === "countIn" && tabVariants[0].beat, 2);
  assert.equal(tabVariants[1].kind === "playing" && tabVariants[1].revision, 5);

  const metro: MetronomeStatus = res.metronomeStatus;
  assert.equal(metro.tray_preset, false);
  assert.equal(metro.playing, true);

  const summary: LibrarySummary = res.librarySummary;
  assert.equal(summary.has_backing, true);
  assert.equal(summary.backing_bytes, 1024);

  const meta: LibraryScoreMeta = res.libraryScoreMeta;
  assert.equal(meta.hasBacking, true);

  const nav: SongNavigation = res.songNavigation;
  assert.equal(nav.prevId, "song-0");
  assert.equal(nav.nextId, null);

  const legacyImport: LegacyLibraryImportResult = res.legacyImport;
  assert.equal(legacyImport.wal_mode, true);
  assert.equal(legacyImport.first_added_id, "song-1");

  const legacyBacking: LegacyBackingImportResult = res.legacyBackingImport;
  assert.deepEqual(legacyBacking.boundIds, ["song-1"]);

  const restoreSnapClean: LibraryRestoreSnapshotResult = res.restoreSnapshotClean;
  assert.equal(restoreSnapClean.committed, true);
  assert.equal(restoreSnapClean.playbackCleared, true);
  assert.equal(restoreSnapClean.playbackCleanupWarning, null);

  const restoreSnapWarn: LibraryRestoreSnapshotResult = res.restoreSnapshotPlaybackWarning;
  assert.equal(restoreSnapWarn.committed, true);
  assert.equal(restoreSnapWarn.playbackCleared, false);
  assert.ok(restoreSnapWarn.playbackCleanupWarning?.includes("曲库已恢复"));

  const restoreBackupClean: LibraryRestoreBackupResult = res.restoreBackupClean;
  assert.equal(restoreBackupClean.committed, true);
  assert.equal(restoreBackupClean.playbackCleared, true);
  assert.equal(restoreBackupClean.playbackCleanupWarning, null);
  assert.equal(restoreBackupClean.songs, 3);
  assert.equal(restoreBackupClean.assets, 2);

  const restoreBackupWarn: LibraryRestoreBackupResult = res.restoreBackupPlaybackWarning;
  assert.equal(restoreBackupWarn.committed, true);
  assert.equal(restoreBackupWarn.playbackCleared, false);
  assert.ok(restoreBackupWarn.playbackCleanupWarning?.includes("音频锁异常"));
  assert.equal(restoreBackupWarn.songs, 3);

  // Legacy Score shape with null defaults & unknown extra fields remains valid for TS Score consumers.
  const legacyScore: Score & Record<string, unknown> = fixture.legacyScoreInput;
  assert.equal(legacyScore.Title, "旧版曲谱");
  assert.equal(legacyScore.LegacyWpfId, 10086);
  assert.equal(
    (legacyScore.Lines[0] as unknown as Record<string, unknown>).LegacyLineTag,
    "keep-line",
  );
  assert.equal(fixture.legacyBackingMetadataInput.LegacyBackingTag, "preserve-backing-ext");
}

function testServiceAndApiDependencyBoundariesAndNoCycles() {
  const srcRoot = path.join(resolveAppRoot(), "src");
  const servicesDir = path.join(srcRoot, "services");
  const apiDir = path.join(srcRoot, "api");

  const importPattern = /(?:^|\n)\s*import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;

  function listTsFiles(dir: string): string[] {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
      .map((name) => path.join(dir, name));
  }

  function extractImports(filePath: string): string[] {
    const content = readFileSync(filePath, "utf8");
    const found: string[] = [];
    for (const match of content.matchAll(importPattern)) {
      found.push(match[1]);
    }
    return found;
  }

  const serviceFiles = listTsFiles(servicesDir);
  const apiFiles = listTsFiles(apiDir);
  assert.ok(serviceFiles.length >= 9, "expected service modules to be audited");
  assert.ok(apiFiles.length >= 4, "expected api modules to be audited");

  // 1. Business services must stay 100% testable without React, Tauri WebView, components, or hooks.
  const forbiddenInServices = [
    /^react(?:\/|$)/,
    /^react-dom(?:\/|$)/,
    /^@tauri-apps\//,
    /(?:^|\/)components\//,
    /(?:^|\/)hooks\//,
  ];
  for (const file of serviceFiles) {
    const rel = path.relative(srcRoot, file);
    for (const spec of extractImports(file)) {
      for (const pattern of forbiddenInServices) {
        assert.equal(
          pattern.test(spec),
          false,
          `service ${rel} must not depend on React/WebView/UI module "${spec}"`,
        );
      }
    }
  }

  // 2. API modules must stay React-free and never depend upward on components, hooks, or services.
  const forbiddenInApi = [
    /^react(?:\/|$)/,
    /^react-dom(?:\/|$)/,
    /(?:^|\/)components\//,
    /(?:^|\/)hooks\//,
    /(?:^|\/)services\//,
  ];
  for (const file of apiFiles) {
    const rel = path.relative(srcRoot, file);
    for (const spec of extractImports(file)) {
      for (const pattern of forbiddenInApi) {
        assert.equal(
          pattern.test(spec),
          false,
          `api module ${rel} must not depend on "${spec}"`,
        );
      }
    }
  }

  // 3. Cycle detection across all src/api/* and src/services/* files.
  const scopedFiles = new Set([...apiFiles, ...serviceFiles].map((f) => path.resolve(f)));
  const graph = new Map<string, string[]>();
  for (const file of scopedFiles) {
    const edges: string[] = [];
    for (const spec of extractImports(file)) {
      let resolvedBase: string | null = null;
      if (spec.startsWith("./") || spec.startsWith("../")) {
        resolvedBase = path.resolve(path.dirname(file), spec);
      } else if (spec.startsWith("@/")) {
        resolvedBase = path.resolve(srcRoot, spec.slice(2));
      }
      if (!resolvedBase) continue;
      for (const candidate of [resolvedBase, `${resolvedBase}.ts`, `${resolvedBase}.tsx`]) {
        if (scopedFiles.has(candidate)) {
          edges.push(candidate);
          break;
        }
      }
    }
    graph.set(file, edges);
  }

  const state = new Map<string, "visiting" | "visited">();
  function dfs(node: string, trail: string[]) {
    state.set(node, "visiting");
    for (const next of graph.get(node) ?? []) {
      if (state.get(next) === "visiting") {
        const cycle = [...trail, node, next].map((p) => path.relative(srcRoot, p)).join(" -> ");
        assert.fail(`circular dependency detected in api/services: ${cycle}`);
      }
      if (!state.has(next)) {
        dfs(next, [...trail, node]);
      }
    }
    state.set(node, "visited");
  }
  for (const file of scopedFiles) {
    if (!state.has(file)) dfs(file, []);
  }
}

function testStructuredIpcErrorContractAndLegacyCompat() {
  const fixture = loadFixture();
  const rustErrors = fixture.rustErrors;
  const compat = fixture.frontendErrorCompat;

  const missing = normalizeIpcError(rustErrors.scoreNotFound);
  assert.ok(missing instanceof NativeCommandError);
  assert.equal(missing.code, IPC_ERROR_CODES.SCORE_NOT_FOUND);
  assert.equal(isKnownIpcErrorCode(missing.code), true);
  assert.equal(missing.message, "曲谱不存在或已删除。");
  assert.equal(String(missing), "曲谱不存在或已删除。");

  const stale = normalizeIpcError(rustErrors.staleActivation);
  assert.equal(stale.code, IPC_ERROR_CODES.STALE_ACTIVATION);
  assert.equal(String(stale), "曲谱切换请求已过期。");

  const cancelled = normalizeIpcError(rustErrors.cancelled);
  assert.equal(cancelled.code, IPC_ERROR_CODES.CANCELLED);
  assert.equal(String(cancelled), "操作已取消。");

  const restoreRejected = normalizeIpcError(rustErrors.restoreRejected);
  assert.equal(restoreRejected.code, IPC_ERROR_CODES.RESTORE_REJECTED);
  assert.equal(isKnownIpcErrorCode(restoreRejected.code), true);
  assert.ok(restoreRejected.message.includes("song_id=bad-1"));

  // Unknown code with misleading missing-score prose stays unknown and readable.
  const unknown = normalizeIpcError(compat.unknownCodeWithMisleadingText);
  assert.equal(unknown.code, "FUTURE_TRANSPORT_ERROR");
  assert.equal(isKnownIpcErrorCode(unknown.code), false);
  assert.notEqual(unknown.code, IPC_ERROR_CODES.SCORE_NOT_FOUND);
  assert.equal(String(unknown), "曲谱不存在或已删除。");

  // Missing-field payloads NEVER retain a destructive code and NEVER format as [object Object].
  for (const malformed of compat.missingFieldPayloads) {
    const parsed = normalizeIpcError(malformed);
    assert.equal(parsed.code, null, `incomplete payload must clear code: ${JSON.stringify(malformed)}`);
    assert.equal(String(parsed).includes("[object Object]"), false);
    assert.ok(parsed.message.length > 0);
  }

  // Legacy strings degrade safely to code=null while preserving readable text.
  for (const legacyText of compat.legacyStrings) {
    const parsed = normalizeIpcError(legacyText);
    assert.equal(parsed.code, null);
    assert.equal(formatIpcErrorMessage(legacyText), legacyText);
  }
}

testTsRequestBuildersMatchSharedFixture();
testBinaryFramingAndHeadersMatchRust();
testTsConsumesAllRustSerializedResponses();
testStructuredIpcErrorContractAndLegacyCompat();
testServiceAndApiDependencyBoundariesAndNoCycles();
console.log("IPC_CONTRACT_P13_PASS");
