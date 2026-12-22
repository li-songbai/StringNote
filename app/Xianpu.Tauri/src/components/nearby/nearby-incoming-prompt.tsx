import { invoke } from "@tauri-apps/api/core";
import { Link2, Radio, Unlink } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { StudioDialog } from "@/components/studio-dialog";
import { Button } from "@/components/ui/button";
import { usePlatform } from "@/platform";
import type { Message } from "@/session";
import {
  AUTO_ACCEPT_SESSION_CAP,
  NearbyContext,
  isPairedSession,
  size,
  terminal,
} from "./nearby-context";
import { TransferDetails } from "./transfer-details";

export function NearbyIncomingPrompt({ busy = false, shareDialogOpen = false, onOpenLanShare, onImported, message }: {
  busy?: boolean;
  shareDialogOpen?: boolean;
  onOpenLanShare?: () => void;
  onImported: () => void;
  message: Message;
}) {
  const { androidPractice } = usePlatform();
  const context = useContext(NearbyContext);
  const job = context?.status.job;
  const lastImported = useRef("");
  const lastFailed = useRef("");
  const seenItemSession = useRef("");
  const seenCommitted = useRef(new Set<string>());
  const seenFailed = useRef(new Set<string>());
  const autoAcceptedCount = useRef(0);
  const autoDecidingBatch = useRef("");
  const [pending, setPending] = useState<string>();
  const [suppress, setSuppress] = useState("");
  const [actionError, setActionError] = useState("");
  const [checkedItems, setCheckedItems] = useState<Set<string>>(() => new Set());
  const [autoAcceptSessionId, setAutoAcceptSessionId] = useState<string | null>(null);

  // Reset per-session tracking whenever session ID changes or ends.
  useEffect(() => {
    const id = job?.id ?? "";
    if (seenItemSession.current !== id) {
      seenItemSession.current = id;
      seenCommitted.current.clear();
      seenFailed.current.clear();
      autoAcceptedCount.current = 0;
      autoDecidingBatch.current = "";
      setActionError("");
    }
    if (!job || terminal(job)) {
      setAutoAcceptSessionId(null);
    }
  }, [job?.id, job?.phase]);

  // Pre-check all items whenever a new v2 batch offer arrives.
  const batchId = job?.batchOffer?.batchId ?? "";
  useEffect(() => {
    if (!job?.batchOffer) return;
    setCheckedItems(new Set(job.batchOffer.items.map((item) => item.itemId)));
    setActionError("");
  }, [batchId]);

  // Notify library refresh & toast for v1 and v2 committed/failed items.
  useEffect(() => {
    if (!job || job.direction !== "receive") return;
    if (job.protocolV2) {
      const items = job.items ?? [];
      let refreshed = false;
      for (const item of items) {
        if (item.status === "committed" && !seenCommitted.current.has(item.itemId)) {
          seenCommitted.current.add(item.itemId);
          if (!refreshed) { onImported(); refreshed = true; }
          message(item.kind === "practicePack" ? `已导入《${item.title}》（含伴奏）。` : `已导入《${item.title}》。`);
        } else if (item.status === "failed" && !seenFailed.current.has(item.itemId)) {
          seenFailed.current.add(item.itemId);
          message(`《${item.title}》未导入：${item.detail || "校验失败"}`, true);
        }
      }
      return;
    }
    if (job.phase === "complete" && job.imported === true && lastImported.current !== job.id) {
      lastImported.current = job.id;
      onImported();
      message(job.kind === "practicePack" ? "已接收并导入曲谱和伴奏。" : "已接收并导入曲谱。");
    } else if (job.phase === "failed" && lastFailed.current !== job.id) {
      lastFailed.current = job.id;
      message("附近传输未完成，没有导入曲谱。", true);
    }
  }, [job, message, onImported]);

  // Session-only in-memory auto-accept when explicitly opted in during this paired session.
  useEffect(() => {
    if (!job || job.direction !== "receive" || !job.protocolV2 || job.phase !== "offer" || !job.batchOffer) return;
    if (busy || pending || autoAcceptSessionId !== job.id) return;
    const offer = job.batchOffer;
    if (autoDecidingBatch.current === offer.batchId) return;
    if (autoAcceptedCount.current + offer.items.length > AUTO_ACCEPT_SESSION_CAP) {
      setAutoAcceptSessionId(null);
      message(`本次自动接收已达 ${AUTO_ACCEPT_SESSION_CAP} 首上限，请手动确认后续曲谱。`);
      return;
    }
    autoDecidingBatch.current = offer.batchId;
    autoAcceptedCount.current += offer.items.length;
    void decideBatch(job.id, offer.batchId, offer.items.map((item) => item.itemId));
  }, [job, busy, pending, autoAcceptSessionId]);

  async function act(command: string, accept?: boolean) {
    if (!job || pending) return;
    setPending(job.id);
    setActionError("");
    try {
      if (command === "nearby_disconnect") {
        await invoke("nearby_disconnect", { sessionId: job.id });
        setSuppress(job.id);
      } else {
        await invoke(command, { id: job.id, ...(accept !== undefined && { accept }) });
        if (command === "nearby_cancel" || accept === false) setSuppress(job.id);
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error) || "操作未完成，请检查连接后重试。");
    } finally {
      setPending(undefined);
    }
  }

  async function decideBatch(sessionId: string, targetBatchId: string, acceptedItemIds: string[]) {
    if (pending) return;
    setPending(targetBatchId);
    setActionError("");
    try {
      await invoke("nearby_decide_batch", { sessionId, batchId: targetBatchId, acceptedItemIds });
    } catch (error) {
      setActionError(String(error) || "接收未能完成，请重试。");
    } finally {
      setPending(undefined);
    }
  }

  if (!job || terminal(job) || job.id === suppress) return null;

  // Compact non-blocking floating banner when paired and idle (receiver), or when sender is paired and SharePanel is closed.
  const showFloatingSender = job.direction === "send" && isPairedSession(job) && !shareDialogOpen;
  const showFloatingReceiver = job.direction === "receive" && job.phase === "paired";
  if (showFloatingSender || showFloatingReceiver) {
    const committedCount = (job.items ?? []).filter((item) => item.status === "committed").length;
    return (
      <aside aria-label="局域网连接状态"
        className={`fixed right-3 z-40 flex max-w-[calc(100vw-1.5rem)] flex-wrap items-center gap-2 rounded-xl border border-[var(--tint-border)] bg-card/95 px-3 py-2 text-xs shadow-lg backdrop-blur-xs ${androidPractice ? "top-[calc(3.5rem+env(safe-area-inset-top))]" : "top-14"}`}>
        <span className="flex min-w-0 items-center gap-1.5 font-semibold text-foreground">
          <Link2 className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span className="truncate">
            {showFloatingSender
              ? `已连接：${job.peerLabel || "附近设备"}${committedCount > 0 ? ` · 已发 ${committedCount} 首` : ""}`
              : `已连接附近设备${committedCount > 0 ? ` · 已导入 ${committedCount} 首` : " · 等待选歌发送"}`}
          </span>
        </span>
        {showFloatingSender && onOpenLanShare && (
          <Button type="button" size="sm" className="h-7 px-2 text-xs" onClick={onOpenLanShare}>选歌发送</Button>
        )}
        <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={!!pending}
          onClick={() => void act("nearby_disconnect")}>
          <Unlink className="size-3" aria-hidden="true" />断开
        </Button>
      </aside>
    );
  }

  if (job.direction !== "receive") return null;

  // v2 Batch offer approval dialog
  if (job.phase === "offer" && job.protocolV2 && job.batchOffer) {
    const offer = job.batchOffer;
    const selectedCount = offer.items.filter((item) => checkedItems.has(item.itemId)).length;
    const selectedBytes = offer.items
      .filter((item) => checkedItems.has(item.itemId))
      .reduce((acc, item) => acc + item.bytes, 0);
    return (
      <StudioDialog
        label={offer.items.length > 1 ? `附近设备发来 ${offer.items.length} 首曲谱` : "附近设备发来曲谱"}
        description="导入为新曲目，不替换当前曲谱。可取消勾选暂不需要的曲目。"
        icon={Radio}
        size="editor"
        layout="fixed"
        closeOnBackdrop={false}
        editor={{ busy: !!pending }}
        close={() => void decideBatch(job.id, offer.batchId, [])}
      >
        <section className="studio-dialog-body grid gap-3 bg-card p-5 text-xs">
          <ul className="m-0 grid list-none gap-1 rounded-xl border border-border bg-secondary/35 p-1.5">
            {offer.items.map((item) => {
              const checked = checkedItems.has(item.itemId);
              return (
                <li key={item.itemId}>
                  <label className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-card/90">
                    <input type="checkbox" className="size-4 shrink-0" checked={checked}
                      disabled={!!pending || busy}
                      onChange={(event) => {
                        setCheckedItems((prev) => {
                          const next = new Set(prev);
                          if (event.target.checked) next.add(item.itemId);
                          else next.delete(item.itemId);
                          return next;
                        });
                      }} />
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <strong className="truncate text-foreground">{item.title}</strong>
                      <span className="text-[11px] text-muted-foreground">
                        {item.kind === "practicePack" ? "曲谱与伴奏" : "仅曲谱"} · {size(item.bytes)}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          <label className="flex cursor-pointer items-center gap-2 rounded-lg bg-secondary/45 px-2.5 py-2 text-[11px] text-muted-foreground">
            <input type="checkbox" className="size-4 shrink-0"
              disabled={!!pending || busy}
              checked={autoAcceptSessionId === job.id}
              onChange={(event) => setAutoAcceptSessionId(event.target.checked ? job.id : null)} />
            <span>本次连接自动接收该设备后续发来的曲谱（断开后失效，最多 {AUTO_ACCEPT_SESSION_CAP} 首）</span>
          </label>
          {busy && <p className="m-0 text-muted-foreground">当前曲库有操作正在完成，稍后再接收或拒收。</p>}
          {actionError && <p role="alert" className="m-0 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">{actionError}</p>}
        </section>
        <div className="studio-dialog-footer">
          <Button type="button" size="sm" variant="ghost" className="mr-auto text-xs text-muted-foreground" disabled={!!pending}
            onClick={() => void act("nearby_disconnect")}>
            <Unlink className="size-3.5" aria-hidden="true" />断开连接
          </Button>
          <Button type="button" size="sm" variant="outline" className="text-xs" disabled={!!pending}
            onClick={() => void decideBatch(job.id, offer.batchId, [])}>
            拒收此批
          </Button>
          <Button type="button" size="sm" className="text-xs" disabled={!!pending || busy || selectedCount === 0}
            onClick={() => void decideBatch(job.id, offer.batchId, offer.items.filter((i) => checkedItems.has(i.itemId)).map((i) => i.itemId))}>
            接收并导入{selectedCount > 0 ? ` (${selectedCount} 首 · ${size(selectedBytes)})` : ""}
          </Button>
        </div>
      </StudioDialog>
    );
  }

  const protectedPhase = job.phase === "verify" || job.phase === "transfer";
  return (
    <StudioDialog
      label="附近设备传来分享"
      icon={Radio}
      size="editor"
      layout="fixed"
      closeOnBackdrop={!protectedPhase}
      closeOnEscape={!protectedPhase}
      editor={{ busy: !!pending }}
      close={() => void act(job.protocolV2 ? "nearby_disconnect" : "nearby_cancel")}
    >
      <section className="studio-dialog-body grid gap-3 bg-card p-5">
        <TransferDetails job={job} busy={!!pending || (busy && job.phase === "offer")}
          verify={(accept) => void act("nearby_verify", accept)}
          decide={(accept) => void act("nearby_decide", accept)}
          cancel={() => void act(job.protocolV2 ? "nearby_disconnect" : "nearby_cancel")} />
        {busy && job.phase === "offer" && <p className="m-0 text-xs text-muted-foreground">当前曲库有操作正在完成，稍后再接收或关闭拒绝。</p>}
        {actionError && <p role="alert" className="m-0 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{actionError}</p>}
      </section>
    </StudioDialog>
  );
}
