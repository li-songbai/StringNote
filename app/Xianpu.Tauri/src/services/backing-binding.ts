import type { LegacyBackingImportResult } from "../api/ipc-types";
import type { Message, OpenScore } from "../api/score-types";
import type { ScoreSession } from "./score-session";
import { classifyIoError, createErrorDeduper, type IoErrorInfo } from "./io-errors";

export type { LegacyBackingImportResult };

export type BackingBindOutcome =
  | { status: "bound" | "detached"; score: OpenScore }
  | { status: "legacy_bound"; result: LegacyBackingImportResult; refreshedScore?: OpenScore }
  | { status: "cancelled" }
  | { status: "target_changed"; error: IoErrorInfo }
  | { status: "saved_stale_ui"; score?: OpenScore; error: IoErrorInfo }
  | { status: "failed"; error: IoErrorInfo };

export interface BackingBindingPorts {
  session: ScoreSession;
  confirm: (message: string, title: string) => Promise<boolean>;
  attachBacking: (target: { id: string; revision: number }, filename: string, bytes: Uint8Array) => Promise<OpenScore>;
  detachBacking: (target: { id: string; revision: number }) => Promise<OpenScore>;
  bindDeckBacking: (
    target: { id: string; revision: number },
    payload: {
      filename: string;
      bytes: Uint8Array;
      loopRange: [number, number] | null;
      speed?: number;
      tonic?: number;
      minor: boolean;
    },
  ) => Promise<OpenScore>;
  importLegacyBacking: (
    dbPath: string,
    sourceDirectory: string,
    songId: string | null,
  ) => Promise<LegacyBackingImportResult>;
  reloadActiveScore: (base: OpenScore) => Promise<{ refreshed: boolean; score?: OpenScore }>;
  onBackingApplied: (scoreId: string, updated: OpenScore) => void;
  onRefreshLibrary: () => void;
  message: Message;
}

const MAX_BACKING_BYTES = 64 * 1024 * 1024;

function reportLegacyBinding(result: LegacyBackingImportResult, scopedTarget: OpenScore | null, message: Message) {
  if (scopedTarget !== null) {
    message(
      result.boundIds.length
        ? "已补绑当前曲谱的旧伴奏。"
        : result.alreadyBound
          ? "当前曲谱已有伴奏，未覆盖。"
          : result.unavailable
            ? "找到了对应的旧记录，但原音频缺失或校验失败。"
            : "这份旧库没有当前曲谱的伴奏记录。",
    );
  } else {
    const skipped = [
      result.alreadyBound ? `已有绑定 ${result.alreadyBound} 条` : "",
      result.unmatched ? `未匹配旧曲谱 ID ${result.unmatched} 条` : "",
      result.unavailable ? `音频缺失、校验失败或无法播放 ${result.unavailable} 条` : "",
      result.independentExisting ? `已有独立真歌 ${result.independentExisting} 首` : "",
    ].filter(Boolean);
    message(
      `已补绑 ${result.boundIds.length} 首曲谱的伴奏、补迁 ${result.independentAdded} 首独立真歌${skipped.length ? `；跳过：${skipped.join("，")}` : ""}。`,
    );
  }
}

export function createBackingBinding(ports: BackingBindingPorts) {
  const deduper = createErrorDeduper();

  function emitError(error: IoErrorInfo) {
    if (deduper.shouldEmit(error)) {
      ports.message(error.message, true);
    }
  }

  function isSameTarget(expected: OpenScore): boolean {
    const { current, writePaused } = ports.session.getState();
    return !writePaused && current === expected && current.id === expected.id && current.revision === expected.revision;
  }

  function targetChangedError(stageLabel: string): IoErrorInfo {
    return classifyIoError(
      new Error(`目标曲谱已切换或已修改（${stageLabel}），本次伴奏操作已中止，未改动当前曲谱。`),
      { stage: "persist" },
    );
  }

  function commitBackingUpdate(
    base: OpenScore,
    updated: OpenScore,
    status: "bound" | "detached",
    successMessage: string,
  ): BackingBindOutcome {
    ports.onRefreshLibrary();
    if (updated.activated === false || updated.id !== base.id || !isSameTarget(base)) {
      const error = classifyIoError(
        new Error("伴奏改动已写入原曲，但当前界面已切换到其他曲谱，请重新打开原曲核对。"),
        { stage: "activate" },
      );
      emitError(error);
      return { status: "saved_stale_ui", score: updated, error };
    }
    ports.session.replaceCurrent(base, updated);
    ports.onBackingApplied(base.id, updated);
    ports.message(successMessage);
    return { status, score: updated };
  }

  /**
   * 3-checkpoint file bind / replace:
   * 1) Verify target before/after file selection
   * 2) Verify target after reading audio bytes (size/non-empty validation)
   * 3) Confirm replacement if target already has backing, then verify target again before IPC
   */
  async function bindFile(
    expectedTarget: OpenScore | null,
    readAudio: () => Promise<{ filename: string; bytes: Uint8Array } | null>,
  ): Promise<BackingBindOutcome> {
    if (!expectedTarget || !isSameTarget(expectedTarget)) {
      const error = targetChangedError("选择文件前");
      emitError(error);
      return { status: "target_changed", error };
    }

    let payload: { filename: string; bytes: Uint8Array } | null;
    try {
      payload = await readAudio();
    } catch (rawError) {
      const error = classifyIoError(rawError, { stage: "read" });
      emitError(error);
      return { status: "failed", error };
    }
    if (!payload) return { status: "cancelled" };

    // Checkpoint 1 (post file selection & read): verify target still matches before confirming/uploading.
    if (!isSameTarget(expectedTarget)) {
      const error = targetChangedError("读取音频后");
      emitError(error);
      return { status: "target_changed", error };
    }

    if (payload.bytes.byteLength === 0 || payload.bytes.byteLength > MAX_BACKING_BYTES) {
      const error = classifyIoError(new Error("请选择 64 MiB 以内的非空音频。"), { stage: "read" });
      emitError(error);
      return { status: "failed", error };
    }

    // Checkpoint 2 (confirm replacement when target already has a backing).
    if (expectedTarget.backing) {
      const existingName = expectedTarget.backing.trackName || "当前伴奏";
      const ok = await ports.confirm(
        `替换《${expectedTarget.score.Title || "未命名曲谱"}》当前绑定的伴奏「${existingName}」及其循环和对齐设置？曲谱内容不会被替换。`,
        "更换伴奏",
      );
      if (!ok) return { status: "cancelled" };

      // Checkpoint 3 (post-confirmation): verify target still matches before writing to Rust.
      if (!isSameTarget(expectedTarget)) {
        const error = targetChangedError("确认替换后");
        emitError(error);
        return { status: "target_changed", error };
      }
    }

    try {
      const updated = await ports.attachBacking(
        { id: expectedTarget.id, revision: expectedTarget.revision },
        payload.filename,
        payload.bytes,
      );
      return commitBackingUpdate(expectedTarget, updated, "bound", "伴奏已保存到曲库。");
    } catch (rawError) {
      const error = classifyIoError(rawError, { stage: "persist" });
      emitError(error);
      return { status: "failed", error };
    }
  }

  async function detach(expectedTarget: OpenScore | null): Promise<BackingBindOutcome> {
    if (!expectedTarget?.backing) return { status: "cancelled" };
    if (!isSameTarget(expectedTarget)) {
      const error = targetChangedError("解除绑定前");
      emitError(error);
      return { status: "target_changed", error };
    }

    const name = expectedTarget.backing.trackName || "当前伴奏";
    const ok = await ports.confirm(
      `解除「${expectedTarget.score.Title}」与「${name}」的绑定？本曲的伴奏循环和对齐设置也会清除；不会删除曲谱、原始音频或独立真歌库中的歌曲。`,
      "解除伴奏绑定",
    );
    if (!ok) return { status: "cancelled" };

    // Post-confirm checkpoint.
    if (!isSameTarget(expectedTarget)) {
      const error = targetChangedError("确认解绑后");
      emitError(error);
      return { status: "target_changed", error };
    }

    try {
      const updated = await ports.detachBacking({
        id: expectedTarget.id,
        revision: expectedTarget.revision,
      });
      return commitBackingUpdate(expectedTarget, updated, "detached", "已解除本曲的伴奏绑定。");
    } catch (rawError) {
      const error = classifyIoError(rawError, { stage: "persist" });
      emitError(error);
      return { status: "failed", error };
    }
  }

  async function bindDeckToExisting(
    expectedTarget: OpenScore | null,
    input: {
      filename: string;
      readBytes: () => Promise<Uint8Array>;
      loopRange: [number, number] | null;
      speed?: number;
      tonic?: number;
      minor: boolean;
    },
  ): Promise<BackingBindOutcome> {
    if (!expectedTarget) {
      const error = classifyIoError(new Error("请先选中一张曲谱，或新建曲谱。"), { stage: "read" });
      emitError(error);
      return { status: "failed", error };
    }
    if (!isSameTarget(expectedTarget)) {
      const error = targetChangedError("绑定原曲前");
      emitError(error);
      return { status: "target_changed", error };
    }

    if (expectedTarget.backing) {
      const ok = await ports.confirm(
        `替换《${expectedTarget.score.Title || "未命名曲谱"}》当前绑定的伴奏及其练曲设置？曲谱内容不会被替换。`,
        "替换曲谱伴奏",
      );
      if (!ok) return { status: "cancelled" };
      if (!isSameTarget(expectedTarget)) {
        const error = targetChangedError("确认替换后");
        emitError(error);
        return { status: "target_changed", error };
      }
    }

    let bytes: Uint8Array;
    try {
      bytes = await input.readBytes();
    } catch (rawError) {
      const error = classifyIoError(rawError, { stage: "read" });
      emitError(error);
      return { status: "failed", error };
    }

    if (!isSameTarget(expectedTarget)) {
      const error = targetChangedError("上传原曲后");
      emitError(error);
      return { status: "target_changed", error };
    }

    try {
      const updated = await ports.bindDeckBacking(
        { id: expectedTarget.id, revision: expectedTarget.revision },
        {
          filename: input.filename,
          bytes,
          loopRange: input.loopRange,
          speed: input.speed,
          tonic: input.tonic,
          minor: input.minor,
        },
      );
      const loopText = input.loopRange ? "，已带入 A–B 循环" : "";
      return commitBackingUpdate(
        expectedTarget,
        updated,
        "bound",
        `原曲已绑定到《${updated.score.Title || "未命名曲谱"}》${loopText}，可切到「上琴练曲」。`,
      );
    } catch (rawError) {
      const error = classifyIoError(rawError, { stage: "persist" });
      emitError(error);
      return { status: "failed", error };
    }
  }

  async function bindLegacyBacking(
    scopedTarget: OpenScore | null,
    pickDbPath: () => Promise<string | null>,
    pickSourceDirectory: () => Promise<string | null>,
  ): Promise<BackingBindOutcome> {
    if (scopedTarget && !isSameTarget(scopedTarget)) {
      const error = targetChangedError("选择旧库前");
      emitError(error);
      return { status: "target_changed", error };
    }

    const dbPath = await pickDbPath();
    if (!dbPath) return { status: "cancelled" };
    if (scopedTarget && !isSameTarget(scopedTarget)) {
      const error = targetChangedError("选择旧数据库后");
      emitError(error);
      return { status: "target_changed", error };
    }

    const sourceDirectory = await pickSourceDirectory();
    if (!sourceDirectory) return { status: "cancelled" };
    if (scopedTarget && !isSameTarget(scopedTarget)) {
      const error = targetChangedError("选择旧曲库目录后");
      emitError(error);
      return { status: "target_changed", error };
    }

    try {
      const result = await ports.importLegacyBacking(
        dbPath,
        sourceDirectory,
        scopedTarget ? scopedTarget.id : null,
      );
      ports.onRefreshLibrary();

      const activeNow = ports.session.getState().current;
      let refreshedScore: OpenScore | undefined;
      if (scopedTarget && result.boundIds.includes(scopedTarget.id)) {
        if (!isSameTarget(scopedTarget)) {
          const error = classifyIoError(
            new Error("旧伴奏已补绑到原曲，但当前界面已切换到其他曲谱，请重新打开原曲核对。"),
            { stage: "activate" },
          );
          emitError(error);
          return { status: "saved_stale_ui", error };
        }
        const reloaded = await ports.reloadActiveScore(scopedTarget);
        if (reloaded.refreshed && reloaded.score) {
          refreshedScore = reloaded.score;
          ports.onBackingApplied(scopedTarget.id, reloaded.score);
        }
      } else if (!scopedTarget && activeNow && result.boundIds.includes(activeNow.id)) {
        const reloaded = await ports.reloadActiveScore(activeNow);
        if (reloaded.refreshed && reloaded.score) {
          refreshedScore = reloaded.score;
          ports.onBackingApplied(activeNow.id, reloaded.score);
        }
      }

      reportLegacyBinding(result, scopedTarget, ports.message);

      return { status: "legacy_bound", result, refreshedScore };
    } catch (rawError) {
      const error = classifyIoError(rawError, { stage: "persist" });
      emitError(error);
      return { status: "failed", error };
    }
  }

  return {
    bindFile,
    detach,
    bindDeckToExisting,
    bindLegacyBacking,
  };
}

export type BackingBindingService = ReturnType<typeof createBackingBinding>;
