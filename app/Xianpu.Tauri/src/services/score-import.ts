import type { Message, OpenScore } from "../api/score-types";
import type { ActivationReason, ScoreActivation } from "./score-activation";
import { classifyIoError, createErrorDeduper, type IoErrorInfo, type IoErrorStage } from "./io-errors";

export type ImportPipelineOutcome =
  | { status: "activated"; score: OpenScore }
  | { status: "saved_not_activated"; score: OpenScore; error: IoErrorInfo }
  | { status: "cancelled" }
  | { status: "busy"; error: IoErrorInfo }
  | { status: "failed"; error: IoErrorInfo };

export interface ScoreImportPorts {
  activation: ScoreActivation;
  isBusy: () => boolean;
  runExclusive: <T>(action: () => Promise<T>) => Promise<{ ran: false } | { ran: true; value: T }>;
  message: Message;
}

export interface RunImportOptions<TPrepared> {
  reason?: ActivationReason;
  skipDraftCheck?: boolean;
  preflight?: () => Promise<TPrepared | null>;
  confirm?: (prepared: TPrepared) => Promise<boolean>;
  persist: (prepared: TPrepared, activationSeq: number) => Promise<OpenScore | null>;
  successMessage?: string | ((opened: OpenScore, prepared: TPrepared) => string);
  savedNotActivatedMessage?: string | ((saved: OpenScore, prepared: TPrepared) => string);
  onCommitted?: (opened: OpenScore, prepared: TPrepared) => void;
  onSavedNotActivated?: (saved: OpenScore, prepared: TPrepared) => void;
  /** Suppress global toast on failure when the caller displays an inline alert itself. */
  inlineErrors?: boolean;
  parseStage?: IoErrorStage;
}

function importOutcome(outcome: Awaited<ReturnType<ScoreActivation["activateImported"]>>): ImportPipelineOutcome {
  if (outcome.status === "activated") {
    return { status: "activated", score: outcome.score };
  }
  if (outcome.status === "saved_not_activated") {
    const title = outcome.score.score.Title?.trim() || "未命名曲谱";
    const error = classifyIoError(
      new Error(`《${title}》已存入曲库，但未切换当前曲谱，可在曲库中重新打开（无需重复导入）。`),
      { stage: "activate" },
    );
    return { status: "saved_not_activated", score: outcome.score, error };
  }
  if (outcome.status === "cancelled" || outcome.status === "stale") {
    return { status: "cancelled" };
  }
  const error = classifyIoError(outcome.error, { stage: "persist" });
  return { status: "failed", error };
}

/**
 * Unified import coordinator enforcing:
 * - Single-flight confirmation guard (double click never writes twice)
 * - Preflight & cancellation never write to library
 * - Draft flush/protection before persist & activation
 * - Categorized error feedback with duplicate suppression & draft preservation
 */
export function createScoreImport(ports: ScoreImportPorts) {
  let activeImports = 0;
  const deduper = createErrorDeduper();

  function reportError(error: IoErrorInfo, inlineErrors = false) {
    if (inlineErrors) return;
    if (deduper.shouldEmit(error)) {
      ports.message(error.message, true);
    }
  }

  async function runImport<TPrepared = void>(
    options: RunImportOptions<TPrepared>,
  ): Promise<ImportPipelineOutcome> {
    if (activeImports > 0 || ports.isBusy()) {
      const error = classifyIoError(new Error("其他任务正在进行，请稍后重试。"));
      reportError(error, options.inlineErrors);
      return { status: "busy", error };
    }

    activeImports += 1;
    try {
      let prepared: TPrepared;
      if (options.preflight) {
        try {
          const result = await options.preflight();
          if (result === null) return { status: "cancelled" };
          prepared = result;
        } catch (rawError) {
          const error = classifyIoError(rawError, { stage: options.parseStage ?? "parse" });
          reportError(error, options.inlineErrors);
          return { status: "failed", error };
        }
      } else {
        prepared = undefined as TPrepared;
      }

      if (options.confirm) {
        let confirmed: boolean;
        try {
          confirmed = await options.confirm(prepared);
        } catch (rawError) {
          const error = classifyIoError(rawError);
          reportError(error, options.inlineErrors);
          return { status: "failed", error };
        }
        if (!confirmed) return { status: "cancelled" };
      }

      let busyRejected = false;
      const outcome = await ports.activation.activateImported(
        async (seq) => {
          const res = await ports.runExclusive(() => options.persist(prepared, seq));
          if (!res.ran) {
            busyRejected = true;
            return null;
          }
          return res.value;
        },
        {
          reason: options.reason ?? "import",
          skipDraftCheck: options.skipDraftCheck,
          successMessage: options.successMessage
            ? (opened) => (typeof options.successMessage === "function"
                ? options.successMessage(opened, prepared)
                : options.successMessage!)
            : undefined,
          savedNotActivatedMessage: options.savedNotActivatedMessage
            ? (saved) => (typeof options.savedNotActivatedMessage === "function"
                ? options.savedNotActivatedMessage(saved, prepared)
                : options.savedNotActivatedMessage!)
            : undefined,
          onCommitted: options.onCommitted ? (opened) => options.onCommitted!(opened, prepared) : undefined,
          onSavedNotActivated: options.onSavedNotActivated
            ? (saved) => options.onSavedNotActivated!(saved, prepared)
            : undefined,
        },
      );

      if (busyRejected) {
        const error = classifyIoError(new Error("其他任务正在进行，请稍后重试。"));
        reportError(error, options.inlineErrors);
        return { status: "busy", error };
      }

      return importOutcome(outcome);
    } finally {
      activeImports -= 1;
    }
  }

  return {
    runImport,
    isImporting: () => activeImports > 0,
  };
}

export type ScoreImportService = ReturnType<typeof createScoreImport>;
