import { formatIpcErrorMessage } from "../api/ipc-types";

export type IoErrorKind =
  | "cancelled"
  | "version_conflict"
  | "unsupported_format"
  | "file_unreadable"
  | "disk_write_failed"
  | "saved_stale_ui"
  | "busy"
  | "unknown";

export type IoErrorStage = "read" | "parse" | "persist" | "write_disk" | "activate";

export interface IoErrorInfo {
  kind: IoErrorKind;
  message: string;
  retryable: boolean;
  keepDraft: boolean;
  alreadySaved: boolean;
}

function rawErrorMessage(error: unknown): string {
  const text = formatIpcErrorMessage(error, "");
  return text.replace(/^(?:Error|SyntaxError|TypeError):\s*/i, "").trim();
}

export function classifyIoError(
  error: unknown,
  context: { stage?: IoErrorStage } = {},
): IoErrorInfo {
  const detail = rawErrorMessage(error);
  const lower = detail.toLowerCase();

  if (
    /已取消|用户取消/.test(detail)
    || /\b(abort|aborted|cancelled|canceled)\b/i.test(lower)
  ) {
    return {
      kind: "cancelled",
      message: detail || "操作已取消。",
      retryable: false,
      keepDraft: false,
      alreadySaved: false,
    };
  }

  if (
    /已写入原曲|已存入曲库.*未切换|已存入曲库.*重新打开|曲谱或版本已切换，未覆盖/.test(detail)
  ) {
    return {
      kind: "saved_stale_ui",
      message: detail || "内容已保存，但当前界面已切换，请重新打开原曲核对（无需重复提交）。",
      retryable: false,
      keepDraft: true,
      alreadySaved: true,
    };
  }

  if (
    /其他任务正在进行|待保存操作过多|任务进行中/.test(detail)
  ) {
    return {
      kind: "busy",
      message: detail || "其他任务正在进行，请稍后重试。",
      retryable: true,
      keepDraft: true,
      alreadySaved: false,
    };
  }

  if (
    /版本冲突|曲谱已更新|曲谱版本|版本已变更|目标曲谱已切换|曲谱已变更/.test(detail)
  ) {
    return {
      kind: "version_conflict",
      message: detail || "曲谱版本已变更，未写入旧草稿。请重新打开核对后再试。",
      retryable: false,
      keepDraft: true,
      alreadySaved: false,
    };
  }

  if (
    context.stage === "write_disk"
    || /写入失败|磁盘|空间不足|只读|no space|enospc|eacces|eperm|erofs|read-only|failed to write|permission denied/i.test(detail)
  ) {
    return {
      kind: "disk_write_failed",
      message: detail
        ? (detail.includes("写入") || detail.includes("只读") || detail.includes("空间")
          ? detail
          : `文件写入失败：${detail}`)
        : "文件写入失败，请检查目标目录权限或剩余空间后重试。",
      retryable: true,
      keepDraft: true,
      alreadySaved: false,
    };
  }

  if (
    context.stage === "parse"
    || error instanceof SyntaxError
    || /格式|不是弦笺|不支持|无法解析|无法播放|声道|采样率|损坏|二维码|口令|后缀不一致|超过单张|超出.*上限|json|utf-8|不完整|无法识别|网格/i.test(detail)
  ) {
    return {
      kind: "unsupported_format",
      message: detail || "文件或内容格式不支持，请检查后重试。",
      retryable: false,
      keepDraft: true,
      alreadySaved: false,
    };
  }

  if (
    context.stage === "read"
    || /找不到|不存在|无法读取|为空|非空|以内|超过\s*\d+\s*mib|not found|enoent|readable|failed to read|permission/i.test(detail)
  ) {
    return {
      kind: "file_unreadable",
      message: detail || "无法读取所选文件，请确认文件存在且未超限后重试。",
      retryable: true,
      keepDraft: true,
      alreadySaved: false,
    };
  }

  return {
    kind: "unknown",
    message: detail || "操作未完成，请稍后重试。",
    retryable: true,
    keepDraft: true,
    alreadySaved: false,
  };
}

export function createErrorDeduper(windowMs = 1500, now: () => number = () => Date.now()) {
  let lastKey = "";
  let lastAt = -Infinity;

  return {
    shouldEmit(error: Pick<IoErrorInfo, "kind" | "message">): boolean {
      if (error.kind === "cancelled") return false;
      const key = `${error.kind}:${error.message.trim()}`;
      const ts = now();
      if (key === lastKey && ts - lastAt < windowMs) {
        return false;
      }
      lastKey = key;
      lastAt = ts;
      return true;
    },
    reset() {
      lastKey = "";
      lastAt = -Infinity;
    },
  };
}
