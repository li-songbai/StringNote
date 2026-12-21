import { invoke } from "@tauri-apps/api/core";
import {
  Check, ChevronRight, Guitar, Link2, Radio, RefreshCw, Search, Send, ShieldCheck, Star, Unlink, X,
} from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { LibrarySummary } from "@/api/studio-types";
import { StudioDialog } from "@/components/studio-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { usePlatform } from "@/platform";
import { subscribeAndroidBeforePause } from "@/platform/android";
import { acquireMulticast, renewMulticast, type ReleaseMulticast } from "@/platform/android-multicast";
import type { Score } from "@/score";
import type { Message } from "@/session";

export type NearbySource = { id: string; revision: number; hasBacking: boolean };
type TransferKind = "score" | "practicePack";
type Phase = "verify" | "waiting" | "paired" | "offering" | "offer" | "transfer" | "complete" | "failed" | "cancelled";
type ItemStatus = "queued" | "offering" | "transferring" | "committed" | "declined" | "aborted" | "failed";
type Peer = { deviceId: string; label: string };
type LanInterface = { ip: string; label: string; automatic?: boolean };
type BatchOfferItem = { itemId: string; kind: TransferKind; title: string; bytes: number };
type BatchOffer = { batchId: string; items: BatchOfferItem[] };
type TransferItemRecord = {
  itemId: string;
  songId?: string | null;
  kind: TransferKind;
  title: string;
  bytes: number;
  transferred: number;
  status: ItemStatus;
  importedId?: string | null;
  detail?: string | null;
};
type NearbyJob = {
  id: string;
  direction: "send" | "receive";
  phase: Phase;
  protocolV2?: boolean;
  peerLabel?: string | null;
  code?: string | null;
  title?: string | null;
  kind?: TransferKind | null;
  bytes?: number | null;
  transferred?: number | null;
  batchOffer?: BatchOffer | null;
  items?: TransferItemRecord[];
  activeItemId?: string | null;
  imported?: boolean;
  detail?: string | null;
};
type NearbyStatus = { running: boolean; deviceId?: string | null; job?: NearbyJob | null };
type NearbyState = {
  enabled: boolean;
  status: NearbyStatus;
  busy: boolean;
  issue: string;
  interfaces: LanInterface[];
  chosenIp: string;
  deviceName: string;
  saveDeviceName: (name: string) => Promise<void>;
  changeNetwork: (ip: string) => Promise<void>;
  changeEnabled: (enabled: boolean) => Promise<void>;
  retry: () => Promise<void>;
};
const KEY = "stringnote.nearby-discovery";
const NAME_KEY = "stringnote.nearby-device-name";
const STOPPED: NearbyStatus = { running: false };
const PERMISSION_ISSUE = "未允许本地网络访问。可以授权后重试，也能继续用原有的分享方式。";
const MAX_PACK_AUDIO_BYTES = Math.floor(63.5 * 1024 * 1024);
const AUTO_ACCEPT_SESSION_CAP = 50;
const NearbyContext = createContext<NearbyState | null>(null);

function readOptIn() {
  try { return localStorage.getItem(KEY) === "on"; }
  catch { return false; }
}

function saveOptIn(enabled: boolean) {
  try { localStorage.setItem(KEY, enabled ? "on" : "off"); }
  catch { /* The current process still honors the choice. */ }
}

function readDeviceName() {
  try { return localStorage.getItem(NAME_KEY) || ""; }
  catch { return ""; }
}

function terminal(job?: NearbyJob | null) {
  return !job || job.phase === "complete" || job.phase === "failed" || job.phase === "cancelled";
}

function isPairedSession(job?: NearbyJob | null) {
  return !!job && (job.phase === "paired" || job.phase === "offering" || (job.phase === "transfer" && !!job.protocolV2));
}

function size(n: number) {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
  if (n >= 1024) return `${Math.ceil(n / 1024)} KiB`;
  return `${n} 字节`;
}

let lifecycle: Promise<void> = Promise.resolve();
function transition<T>(fn: () => Promise<T>): Promise<T> {
  const work = lifecycle.then(fn);
  lifecycle = work.then(() => undefined, () => undefined);
  return work;
}

export function NearbyProvider({ children }: { children: ReactNode }) {
  const { androidPractice, macosShell, windowsShell } = usePlatform();
  const defaultName = androidPractice ? "Android 设备" : macosShell ? "Mac 电脑" : windowsShell ? "Windows 电脑" : "弦笺设备";
  const [customName, setCustomName] = useState(readDeviceName);
  const deviceName = customName || defaultName;
  const deviceNameRef = useRef(deviceName);
  deviceNameRef.current = deviceName;
  const [enabled, setEnabled] = useState(readOptIn);
  // Desktop stays active while the window is visible (even if another window is focused);
  // minimizing/hiding the window or backgrounding Android immediately pauses nearby sessions.
  const [foreground, setForeground] = useState(() => !document.hidden);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<NearbyStatus>(STOPPED);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [interfaces, setInterfaces] = useState<LanInterface[]>([]);
  const [chosenIp, setChosenIp] = useState("");
  const address = useRef("");
  const mounted = useRef(false);
  const authorizing = useRef(false);
  const pauseEpoch = useRef(0);

  useEffect(() => {
    mounted.current = true;
    const pause = () => { ++pauseEpoch.current; setForeground(false); };
    const activate = () => { if (!document.hidden) setForeground(true); };
    const visibility = () => { if (document.hidden) pause(); else activate(); };
    const unsub = androidPractice ? subscribeAndroidBeforePause(pause) : undefined;
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", activate);
    window.addEventListener("focus", activate);
    return () => {
      mounted.current = false;
      unsub?.();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("pageshow", activate);
      window.removeEventListener("focus", activate);
    };
  }, [androidPractice]);

  useEffect(() => {
    if (!enabled || !foreground) {
      setStatus(STOPPED);
      return;
    }
    let disposed = false;
    let started = false;
    let timer: number | undefined;
    let heartbeat: number | undefined;
    let lease: ReleaseMulticast | undefined;
    const epoch = pauseEpoch.current;
    const active = () => !disposed && !document.hidden && epoch === pauseEpoch.current;
    async function stop() {
      window.clearInterval(heartbeat);
      if (started) {
        started = false;
        await invoke("nearby_stop").catch(() => {});
      }
      const release = lease;
      lease = undefined;
      await release?.();
    }
    const refresh = async () => {
      if (!active()) return;
      try {
        const next = await invoke<NearbyStatus>("nearby_status");
        if (!active()) return;
        setStatus(next);
        if (!next.running) {
          setIssue("附近发现已停止，可重新开启或使用连接口令。");
          void transition(stop);
          return;
        }
        const pollMs = next.job && !terminal(next.job) ? 350 : 700;
        timer = window.setTimeout(() => void refresh(), pollMs);
      } catch {
        if (!active()) return;
        setStatus(STOPPED);
        setIssue("无法读取附近设备状态，可重试。");
        void transition(stop);
      }
    };
    setIssue("");
    setStatus(STOPPED);
    void transition(async () => {
      // Restoring a saved preference must never open an Android permission dialog.
      if (androidPractice && !await invoke<boolean>("android_local_network_status")) {
        // The permission Activity may finish just before Android reports grant.
        await new Promise((resolve) => window.setTimeout(resolve, 220));
        if (!active()) return;
        if (!await invoke<boolean>("android_local_network_status")) {
          if (active()) setIssue(PERMISSION_ISSUE);
          return;
        }
      }
      if (!active()) return;
      const available = await invoke<LanInterface[]>("lan_interfaces");
      if (!active()) return;
      const distinct = [...new Map(available.map((entry) => [entry.ip, entry])).values()];
      setInterfaces(distinct);
      const bindIp = address.current;
      if (bindIp && !distinct.some((entry) => entry.ip === bindIp)) {
        address.current = "";
        setChosenIp("");
        setIssue("先前选择的网络已不可用。请选择另一个本机地址，或重试自动选择。");
        return;
      }
      if (!distinct.length) {
        setIssue("没找到可用的本地 IPv4 网络，请连上 Wi-Fi 后重试。");
        return;
      }
      if (androidPractice) lease = await acquireMulticast(active);
      if (!active()) { await stop(); return; }
      started = true;
      await invoke("nearby_start", { ...(bindIp && { bindIp }), deviceName: deviceNameRef.current });
      if (active()) {
        if (lease) heartbeat = window.setInterval(() => { if (active()) void renewMulticast(active); }, 60_000);
        void refresh();
      }
    }).catch((error: unknown) => {
      if (active()) {
        setStatus(STOPPED);
        const detail = String(error);
        setIssue(detail.includes("检测到多个本地网络") ? "检测到多个本地网络，请在下方选择设备所在的 Wi-Fi 或网线。" : "无法开启附近发现。检查本地网络，或改用连接口令。");
      }
      void transition(stop);
    });
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.clearInterval(heartbeat);
      void transition(stop);
    };
  }, [androidPractice, enabled, foreground, version]);

  async function changeEnabled(next: boolean) {
    if (authorizing.current) return;
    if (!next) {
      saveOptIn(false);
      setEnabled(false);
      setIssue("");
      return;
    }
    authorizing.current = true;
    setBusy(true);
    setIssue("");
    try {
      if (androidPractice && !await invoke<boolean>("android_local_network")) {
        if (mounted.current) setIssue(PERMISSION_ISSUE);
        return;
      }
      if (!mounted.current) return;
      saveOptIn(true);
      setEnabled(true);
      if (!document.hidden) setForeground(true);
      setVersion((v) => v + 1);
    } catch {
      if (mounted.current) setIssue(PERMISSION_ISSUE);
    } finally {
      authorizing.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function changeNetwork(ip: string) {
    if (!enabled || !foreground || document.hidden || authorizing.current || !terminal(status.job)
      || ip === address.current || (ip && !interfaces.some((entry) => entry.ip === ip))) return;
    const epoch = pauseEpoch.current;
    authorizing.current = true;
    setBusy(true);
    try {
      const latest = await invoke<NearbyStatus>("nearby_status");
      if (!mounted.current || document.hidden || epoch !== pauseEpoch.current) return;
      if (!terminal(latest.job)) {
        setStatus(latest);
        return;
      }
      address.current = ip;
      setChosenIp(ip);
      setVersion((v) => v + 1);
    } catch {
      if (mounted.current && epoch === pauseEpoch.current) setIssue("无法确认附近传输的状态。请稍后再切换网络。");
    } finally {
      authorizing.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function saveDeviceName(input: string) {
    const name = input.trim() || defaultName;
    if ([...name].length > 32 || /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u.test(name)) {
      throw new Error("请用 32 个以内的可见字符。");
    }
    if (name === deviceName) return;
    if (enabled && !status.running && !issue) throw new Error("附近发现正在启动，请稍后再试。");
    await transition(async () => {
      if (enabled) await invoke("nearby_rename", { deviceName: name });
      deviceNameRef.current = name;
      setCustomName(name);
      try { localStorage.setItem(NAME_KEY, name); } catch { /* Keep it for this session. */ }
    });
  }

  async function retry() {
    if (!enabled || issue === PERMISSION_ISSUE) return changeEnabled(true);
    if (!authorizing.current && foreground && !document.hidden && terminal(status.job)) setVersion((v) => v + 1);
  }

  return <NearbyContext.Provider value={{ enabled, status, busy, issue, interfaces, chosenIp, deviceName, saveDeviceName, changeEnabled, changeNetwork, retry }}>
    {children}
  </NearbyContext.Provider>;
}

function TransferDetails({ job, busy, verify, decide, cancel }: {
  job: NearbyJob;
  busy: boolean;
  verify: (accept: boolean) => void;
  decide: (accept: boolean) => void;
  cancel: () => void;
}) {
  const label = job.kind === "practicePack" ? "曲谱与伴奏" : "曲谱";
  const numericCode = job.code?.replace(/\s/g, "");
  const code = numericCode && /^\d{8}$/.test(numericCode) ? numericCode : undefined;
  const pct = !!job.bytes && typeof job.transferred === "number"
    ? Math.max(0, Math.min(100, Math.floor(job.transferred / job.bytes * 100))) : undefined;
  if (job.phase === "verify") return <div className="grid gap-2 text-xs">
    <div className="flex items-center gap-2 font-semibold text-foreground"><ShieldCheck className="size-4" aria-hidden="true" />两台设备都要确认同一个 8 位码</div>
    <p className="m-0 text-muted-foreground">核验通过后会保持当前连接，可直接多次点选发送曲谱。</p>
    <div className="tabular-nums rounded-lg bg-accent p-2 text-center text-xl font-bold tracking-widest text-accent-foreground"
      role="status">{code ? `${code.slice(0, 4)} ${code.slice(4)}` : "等待核对码…"}</div>
    <div className="grid grid-cols-2 gap-2">
      <Button type="button" className="px-2 text-xs" variant="outline" disabled={busy} onClick={() => verify(false)}>不一致，取消</Button>
      <Button type="button" className="px-2 text-xs" disabled={busy || !code} onClick={() => verify(true)}>两边一致</Button>
    </div>
  </div>;
  if (job.phase === "offer" && job.direction === "receive") return <div className="grid gap-2 text-xs">
    <strong className="break-words text-sm text-foreground">{job.title || "未命名曲谱"}</strong>
    <p className="m-0 text-muted-foreground">{label}{typeof job.bytes === "number" ? ` · ${size(job.bytes)}` : ""}。导入为新曲目，不替换当前曲谱。</p>
    <div className="grid grid-cols-2 gap-2">
      <Button type="button" className="px-2 text-xs" variant="outline" disabled={busy} onClick={() => decide(false)}>拒收</Button>
      <Button type="button" className="px-2 text-xs" disabled={busy} onClick={() => decide(true)}>接收并导入</Button>
    </div>
  </div>;
  if (job.phase === "transfer") {
    const activeItem = job.items?.find((item) => item.itemId === job.activeItemId);
    const title = activeItem?.title || job.title;
    const totalDone = (job.items ?? []).filter((item) => item.status === "committed").length;
    return <div className="grid gap-2 text-xs">
      <p role="status" className="m-0 font-semibold text-foreground">
        {job.direction === "receive" ? "正在接收" : "正在发送"}{title ? `《${title}》` : label}{pct !== undefined ? ` · ${pct}%` : "…"}
      </p>
      <div className="h-2 w-full overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label="传输进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? 0}>
        <div className="h-full rounded-full bg-primary transition-[width] duration-150" style={{ width: `${pct ?? 15}%` }} />
      </div>
      {job.protocolV2 && totalDone > 0 && <p className="m-0 text-muted-foreground">本次连接已导入 {totalDone} 首。</p>}
      <Button type="button" className="justify-self-start px-2 text-xs" variant="outline" disabled={busy} onClick={cancel}>
        {job.protocolV2 ? "断开连接" : "取消传输"}
      </Button>
    </div>;
  }
  if (job.phase === "complete") return <p role="status" className="m-0 text-xs text-foreground">{job.direction === "send" ? "已送达，对方已导入曲谱。" : "已导入曲库。"}</p>;
  if (job.phase === "failed") return <p role="alert" className="m-0 text-xs text-destructive">{job.detail || "传输未完成。请确认两台设备在同一可互访网络，再重试。"}</p>;
  if (job.phase === "cancelled") return <p role="status" className="m-0 text-xs text-muted-foreground">连接已断开。</p>;
  return <div className="grid gap-2 text-xs">
    <p role="status" className="m-0 text-muted-foreground">正在等待对方确认…</p>
    <Button type="button" className="justify-self-start px-2 text-xs" variant="outline" disabled={busy} onClick={cancel}>取消</Button>
  </div>;
}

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

function PairedSenderPicker({ job, score, source, message, onDisconnect }: {
  job: NearbyJob;
  score?: Score;
  source?: NearbySource;
  message: Message;
  onDisconnect: () => void;
}) {
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [includeBackingDefault, setIncludeBackingDefault] = useState(true);
  const [kindOverrides, setKindOverrides] = useState<Record<string, TransferKind>>({});
  const [songs, setSongs] = useState<LibrarySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [sendingKey, setSendingKey] = useState("");
  const [pickerError, setPickerError] = useState("");
  const seenCommitted = useRef(new Set<string>());

  useEffect(() => {
    let stale = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void invoke<LibrarySummary[]>("search_library", {
        query: query.trim(),
        favoritesOnly,
        category: null,
      }).then(
        (rows) => { if (!stale) { setSongs(rows); setLoading(false); } },
        () => { if (!stale) { setLoading(false); setPickerError("无法读取曲库列表。"); } },
      );
    }, 120);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [query, favoritesOnly]);

  // Toast whenever a song finishes committing on the receiver.
  useEffect(() => {
    for (const item of job.items ?? []) {
      if (item.status === "committed" && !seenCommitted.current.has(item.itemId)) {
        seenCommitted.current.add(item.itemId);
        message(`《${item.title}》已送达并导入对方曲库。`);
      }
    }
  }, [job.items, message]);

  const orderedSongs = useMemo(() => {
    if (!source?.id) return songs;
    const current = songs.find((s) => s.id === source.id);
    if (!current) return songs;
    return [current, ...songs.filter((s) => s.id !== source.id)];
  }, [songs, source?.id]);

  // Map songId -> latest transfer item record in this session.
  const latestBySong = useMemo(() => {
    const map = new Map<string, TransferItemRecord>();
    for (const item of job.items ?? []) {
      if (item.songId) map.set(item.songId, item);
    }
    return map;
  }, [job.items]);

  function effectiveKind(song: LibrarySummary): TransferKind {
    if (!song.has_backing || (song.backing_bytes ?? 0) > MAX_PACK_AUDIO_BYTES) return "score";
    return kindOverrides[song.id] ?? (includeBackingDefault ? "practicePack" : "score");
  }

  function buildRequest(song: LibrarySummary) {
    const kind = effectiveKind(song);
    const isOpen = source?.id === song.id;
    return {
      songId: song.id,
      revision: isOpen ? source.revision : null,
      score: isOpen && kind === "score" && score ? score : null,
      kind,
    };
  }

  async function sendList(targets: LibrarySummary[], key: string) {
    if (!targets.length || sendingKey) return;
    setSendingKey(key);
    setPickerError("");
    try {
      await invoke("nearby_send_items", {
        sessionId: job.id,
        items: targets.map(buildRequest),
      });
      if (key === "batch") setSelectedIds(new Set());
    } catch (error) {
      setPickerError(String(error) || "发送请求未能发出，请重试。");
    } finally {
      setSendingKey("");
    }
  }

  async function abortItem(itemId: string) {
    setPickerError("");
    try {
      await invoke("nearby_abort_item", { sessionId: job.id, itemId });
    } catch (error) {
      setPickerError(String(error) || "无法取消该曲目。");
    }
  }

  const activeItem = (job.items ?? []).find((item) => item.itemId === job.activeItemId);
  const activePct = activeItem && activeItem.bytes > 0
    ? Math.max(0, Math.min(100, Math.floor((activeItem.transferred / activeItem.bytes) * 100)))
    : undefined;
  const committedCount = (job.items ?? []).filter((item) => item.status === "committed").length;
  const v1Locked = !job.protocolV2 && (job.items?.length ?? 0) > 0;
  const selectedSongs = orderedSongs.filter((song) => selectedIds.has(song.id));

  return (
    <div className="grid min-w-0 gap-2 border-t border-border/70 pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--tint-border)] bg-accent/60 px-2.5 py-2">
        <div className="grid min-w-0 gap-0.5">
          <span className="flex items-center gap-1.5 font-semibold text-foreground">
            <Link2 className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="truncate">已连接：{job.peerLabel || "附近设备"}</span>
          </span>
          <span className="text-[11px] text-muted-foreground">
            {job.protocolV2
              ? `已加密核验 · 点选曲目即可连续发送${committedCount > 0 ? ` · 已送达 ${committedCount} 首` : ""}`
              : "对方版本较旧，本次连接仅支持发送 1 首曲谱"}
          </span>
        </div>
        <Button type="button" size="sm" variant="outline" className="h-8 shrink-0 gap-1 px-2 text-xs" onClick={onDisconnect}>
          <Unlink className="size-3.5" aria-hidden="true" />断开连接
        </Button>
      </div>

      {job.phase === "offering" && (
        <p role="status" className="m-0 rounded-md bg-secondary px-2.5 py-1.5 text-muted-foreground">
          已发出曲谱清单，等待对方确认接收…
        </p>
      )}

      {activeItem && activeItem.status === "transferring" && (
        <div className="grid gap-1.5 rounded-lg border border-border bg-card p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-semibold text-foreground">
              正在发送《{activeItem.title}》{activePct !== undefined ? ` · ${activePct}%` : ""}
            </span>
            {job.protocolV2 && (
              <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs"
                onClick={() => void abortItem(activeItem.itemId)}>跳过此首</Button>
            )}
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary" role="progressbar" aria-label="当前曲谱发送进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={activePct ?? 0}>
            <div className="h-full rounded-full bg-primary transition-[width] duration-150" style={{ width: `${activePct ?? 15}%` }} />
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <div className="relative min-w-[140px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input type="search" value={query} placeholder="搜索曲库曲名 / 歌手"
            aria-label="搜索待发送曲谱"
            className="h-8 pl-8 text-xs"
            onChange={(event) => setQuery(event.target.value)} />
        </div>
        <Button type="button" size="sm" variant={favoritesOnly ? "secondary" : "outline"}
          aria-pressed={favoritesOnly} className="h-8 gap-1 px-2 text-xs"
          onClick={() => setFavoritesOnly((prev) => !prev)}>
          <Star className="size-3.5" aria-hidden="true" />收藏
        </Button>
        <Button type="button" size="sm" variant={includeBackingDefault ? "secondary" : "outline"}
          aria-pressed={includeBackingDefault} className="h-8 gap-1 px-2 text-xs"
          onClick={() => { setIncludeBackingDefault((prev) => !prev); setKindOverrides({}); }}>
          <Guitar className="size-3.5" aria-hidden="true" />{includeBackingDefault ? "含伴奏" : "仅曲谱"}
        </Button>
      </div>

      {pickerError && <p role="alert" className="m-0 text-destructive">{pickerError}</p>}

      {loading && songs.length === 0 ? (
        <p className="m-0 py-3 text-center text-muted-foreground">正在加载曲库…</p>
      ) : orderedSongs.length === 0 ? (
        <p className="m-0 py-3 text-center text-muted-foreground">没有匹配的曲谱。</p>
      ) : (
        <ul className="m-0 grid list-none gap-1 rounded-lg border border-border bg-card p-1">
          {orderedSongs.map((song) => {
            const record = latestBySong.get(song.id);
            const inFlight = record?.status === "queued" || record?.status === "offering" || record?.status === "transferring";
            const oversizedBacking = song.has_backing && (song.backing_bytes ?? 0) > MAX_PACK_AUDIO_BYTES;
            const kind = effectiveKind(song);
            const checked = selectedIds.has(song.id);
            const rowPct = record?.status === "transferring" && record.bytes > 0
              ? Math.floor((record.transferred / record.bytes) * 100)
              : undefined;

            return (
              <li key={song.id} className="flex min-h-11 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-secondary/50">
                {job.protocolV2 && (
                  <input type="checkbox" className="size-4 shrink-0 accent-[var(--brand)]"
                    aria-label={`选择 ${song.title || "未命名曲谱"}`}
                    checked={checked} disabled={inFlight}
                    onChange={(event) => {
                      setSelectedIds((prev) => {
                        const next = new Set(prev);
                        if (event.target.checked) next.add(song.id);
                        else next.delete(song.id);
                        return next;
                      });
                    }} />
                )}
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <div className="flex items-center gap-1.5">
                    <strong className="truncate text-foreground">{song.title || "未命名曲谱"}</strong>
                    {source?.id === song.id && (
                      <span className="shrink-0 rounded bg-accent px-1 py-0.5 text-[10px] font-medium text-accent-foreground">当前</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                    {song.artist && <span className="max-w-28 truncate">{song.artist}</span>}
                    {song.has_backing && (
                      oversizedBacking ? (
                        <span>伴奏超 64 MiB（仅发曲谱）</span>
                      ) : (
                        <button type="button"
                          className="rounded border border-border px-1.5 py-0 text-[10px] font-medium text-foreground hover:bg-secondary"
                          onClick={() => setKindOverrides((prev) => ({ ...prev, [song.id]: kind === "practicePack" ? "score" : "practicePack" }))}>
                          {kind === "practicePack"
                            ? `曲谱+伴奏${song.backing_bytes ? ` ${size(song.backing_bytes)}` : ""}`
                            : "仅曲谱"}
                        </button>
                      )
                    )}
                    {record?.status === "committed" && (
                      <span className="inline-flex items-center gap-0.5 font-medium text-primary">
                        <Check className="size-3" aria-hidden="true" />已送达
                      </span>
                    )}
                    {record?.status === "declined" && <span className="text-muted-foreground">对方拒收</span>}
                    {record?.status === "aborted" && <span className="text-muted-foreground">已取消</span>}
                    {record?.status === "failed" && (
                      <span className="truncate text-destructive" title={record.detail || undefined}>
                        失败{record.detail ? `：${record.detail}` : ""}
                      </span>
                    )}
                  </div>
                </div>
                <div className="shrink-0">
                  {record?.status === "queued" ? (
                    <Button type="button" size="sm" variant="ghost" className="h-8 gap-1 px-2 text-xs text-muted-foreground"
                      onClick={() => void abortItem(record.itemId)}>
                      <X className="size-3" aria-hidden="true" />排队中
                    </Button>
                  ) : record?.status === "offering" ? (
                    <span className="px-1.5 text-[11px] text-muted-foreground">待确认</span>
                  ) : record?.status === "transferring" ? (
                    <span className="px-1.5 text-[11px] font-medium tabular-nums text-primary">
                      {rowPct !== undefined ? `${rowPct}%` : "发送中"}
                    </span>
                  ) : (
                    <Button type="button" size="sm" variant={record?.status === "committed" ? "ghost" : "outline"}
                      className="h-8 gap-1 px-2.5 text-xs"
                      disabled={!!sendingKey || v1Locked}
                      onClick={() => void sendList([song], song.id)}>
                      <Send className="size-3" aria-hidden="true" />
                      {record?.status === "committed" ? "再发" : record?.status === "failed" ? "重试" : "发送"}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {job.protocolV2 && selectedSongs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-2">
          <span className="font-medium text-foreground">已选 {selectedSongs.length} 首</span>
          <div className="flex items-center gap-1.5">
            <Button type="button" size="sm" variant="ghost" className="h-8 px-2 text-xs"
              disabled={!!sendingKey} onClick={() => setSelectedIds(new Set())}>清空</Button>
            <Button type="button" size="sm" className="h-8 gap-1 px-3 text-xs"
              disabled={!!sendingKey} onClick={() => void sendList(selectedSongs, "batch")}>
              <Send className="size-3.5" aria-hidden="true" />发送已选 ({selectedSongs.length})
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function NearbyTransferSurface({ score, source, message }: {
  score?: Score;
  source?: NearbySource;
  message: Message;
}) {
  const context = useContext(NearbyContext);
  const running = !!context?.status.running;
  const existing = context?.status.job;
  const [peers, setPeers] = useState<Peer[]>();
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [nameError, setNameError] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const [ownId, setOwnId] = useState("");
  const live = useRef(false);
  const announced = useRef("");
  const myId = useRef("");
  const current = useRef(existing);
  current.current = existing;

  // Re-attach to an already-active outgoing paired session when reopening SharePanel!
  useEffect(() => {
    if (existing && existing.direction === "send" && !terminal(existing) && !ownId) {
      myId.current = existing.id;
      setOwnId(existing.id);
    }
  }, [existing?.id, existing?.direction, existing?.phase, ownId]);

  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      const id = myId.current;
      const activeJob = current.current;
      // Keep an established v2 paired session alive when closing the dialog (floating status bar takes over);
      // only cancel an unfinished pre-pairing attempt on unmount.
      if (id && !isPairedSession(activeJob) && (activeJob?.id !== id || !terminal(activeJob))) {
        void invoke("nearby_cancel", { id }).catch(() => {});
      }
    };
  }, []);

  async function refresh() {
    if (!running) return;
    setWorking("list");
    setError("");
    try {
      const peers = await invoke<Peer[]>("nearby_list");
      if (live.current) setPeers(peers);
    } catch {
      if (live.current) setError("无法查看附近设备，可尝试刷新。");
    } finally {
      if (live.current) setWorking("");
    }
  }

  useEffect(() => {
    if (!running) { setPeers(undefined); return; }
    void refresh();
  }, [running]);

  async function connectPeer(peer: Peer) {
    if (!running || !terminal(existing) || working) return;
    setWorking("connect");
    setError("");
    try {
      const { id } = await invoke<{ id: string }>("nearby_connect", {
        deviceId: peer.deviceId,
      });
      if (!live.current) { await invoke("nearby_disconnect", { sessionId: id }).catch(() => {}); return; }
      myId.current = id;
      setOwnId(id);
    } catch (err) {
      if (live.current) setError(String(err) || "没能联系到这台设备。确认对方仍在前台，再刷新附近设备。");
    } finally {
      if (live.current) setWorking("");
    }
  }

  async function act(command: "nearby_verify" | "nearby_cancel" | "nearby_disconnect", accept?: boolean) {
    const activeId = ownId || existing?.id;
    if (!activeId || working || (command === "nearby_verify" && existing?.id !== activeId)) return;
    setWorking(command);
    setError("");
    try {
      if (command === "nearby_disconnect") {
        await invoke("nearby_disconnect", { sessionId: activeId });
      } else {
        await invoke(command, { id: activeId, ...(accept !== undefined && { accept }) });
      }
    } catch {
      if (live.current) setError("操作未完成，请重试。");
    } finally {
      if (live.current) setWorking("");
    }
  }

  useEffect(() => {
    if (existing?.id === ownId && existing?.phase === "complete" && announced.current !== ownId) {
      announced.current = ownId;
      message(existing.kind === "practicePack" ? "曲谱和伴奏已送达并导入。" : "曲谱已送达并导入。");
    }
  }, [existing?.id, existing?.phase, existing?.kind, ownId, message]);

  if (!context) return null;
  const ownDevice = context;
  async function submitName() {
    setSavingName(true);
    setNameError("");
    try {
      await ownDevice.saveDeviceName(nameDraft);
      if (live.current) setEditingName(false);
    } catch (err) {
      if (live.current) setNameError(err instanceof Error ? err.message : "没能保存设备名称，请重试。");
    } finally {
      if (live.current) setSavingName(false);
    }
  }
  const ordered = [...(peers ?? [])].sort((a, b) => a.label.localeCompare(b.label, "zh-CN") || a.deviceId.localeCompare(b.deviceId));
  const job = existing && (existing.id === ownId || (existing.direction === "send" && !terminal(existing))) ? existing : undefined;
  const pairedSender = job && job.direction === "send" && isPairedSession(job);
  const awaiting = !!ownId && !job;
  const disabled = !!working || awaiting || !terminal(existing);

  return (
    <div className="grid min-w-0 gap-2 rounded-lg bg-secondary/45 p-2.5 text-xs">
      {!pairedSender && <>
      <label className="flex min-w-0 items-center gap-2 rounded-lg px-1 py-1 font-semibold text-foreground">
        <input type="checkbox" className="size-4 shrink-0 accent-[var(--brand)]" checked={context.enabled} disabled={context.busy}
          onChange={(event) => void context.changeEnabled(event.target.checked)} />
        <span>允许附近设备发现</span>
      </label>
      <p className="m-0 text-muted-foreground">只在弦笺前台、同一可互访网络中可见。连接核验一次即可连续选歌互传。</p>
      {context.issue && <div className="grid gap-1">
        <p role="alert" className="m-0 text-destructive">{context.issue}</p>
        <Button type="button" size="sm" variant="outline" className="justify-self-start text-xs" disabled={context.busy}
          onClick={() => void context.retry()}>{context.issue === PERMISSION_ISSUE ? "授权 / 重试" : "重试"}</Button>
      </div>}
      {context.enabled && !context.issue && !running && <p role="status" className="m-0 text-muted-foreground">正在开启附近发现…</p>}
      <div className="grid min-w-0 gap-1.5 rounded-lg border border-border/70 bg-card px-2.5 py-2">
        {editingName ? <form className="grid min-w-0 gap-1.5" onSubmit={(event) => { event.preventDefault(); void submitName(); }}>
          <label className="grid min-w-0 gap-1 font-semibold">
            本机设备名称
            <Input className="h-9 min-w-0 text-sm" type="text" autoComplete="off" autoFocus
              maxLength={64} value={nameDraft} disabled={savingName} onChange={(event) => setNameDraft(event.target.value)} />
          </label>
          <p className="m-0 text-muted-foreground">开启发现后，同一局域网的弦笺设备能看到这个名称。不使用系统主机名。</p>
          {nameError && <p role="alert" className="m-0 text-destructive">{nameError}</p>}
          <div className="flex flex-wrap justify-end gap-1.5">
            <Button type="button" size="sm" variant="ghost" disabled={savingName} onClick={() => setEditingName(false)}>取消</Button>
            <Button type="submit" size="sm" disabled={savingName}>保存名称</Button>
          </div>
        </form> : <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="grid min-w-0 gap-0.5">
            <span className="text-muted-foreground">本机设备</span>
            <strong className="break-all text-sm text-foreground">{context.deviceName}</strong>
            {running && <span className="flex items-center gap-1 text-muted-foreground">
              <Radio className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
              {context.status.deviceId ? `可被发现 · 编号 ${context.status.deviceId.slice(-8)}` : "附近发现已开启"}
            </span>}
          </div>
          <Button type="button" size="sm" variant="ghost" className="shrink-0 text-xs" disabled={context.busy || disabled}
            onClick={() => { setNameDraft(context.deviceName); setNameError(""); setEditingName(true); }}>改名</Button>
        </div>}
      </div>
      {context.enabled && context.interfaces.length > 1 && (
        <label className="grid min-w-0 gap-1 rounded-md border border-border/70 px-2 py-1.5 text-muted-foreground">
          <span>当前网络</span>
          <NativeSelect aria-label="当前网络" className="w-full" value={context.chosenIp}
            disabled={context.busy || disabled || (!running && !context.issue)}
            onChange={(event) => void context.changeNetwork(event.target.value)}>
            <NativeSelectOption value="">{context.interfaces.find((entry) => entry.automatic)?.label
              ? "自动 · " + context.interfaces.find((entry) => entry.automatic)?.label
              : "请选择 Wi-Fi 或网线"}</NativeSelectOption>
            {context.interfaces.map((entry) => <NativeSelectOption key={entry.ip} value={entry.ip}>{entry.label || entry.ip}</NativeSelectOption>)}
          </NativeSelect>
        </label>
      )}
      </>}

      {running && pairedSender && (
        <PairedSenderPicker job={job} score={score} source={source} message={message}
          onDisconnect={() => void act("nearby_disconnect")} />
      )}

      {running && !pairedSender && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border/70 pt-2">
            <strong className="text-foreground">连接附近设备</strong>
            <Button type="button" size="sm" variant="ghost" className="gap-1 px-2 text-xs" disabled={disabled}
              onClick={() => void refresh()}><RefreshCw className="size-3.5" aria-hidden="true" />刷新设备</Button>
          </div>
          {!disabled && peers?.length === 0 && <p className="m-0 flex items-center gap-1.5 text-muted-foreground">
            <Search className="size-3.5 shrink-0" aria-hidden="true" />还没有发现设备，请让对方开启发现并保持前台。
          </p>}
          {!!ordered.length && <ul className="m-0 grid list-none gap-1 p-0">{ordered.map((peer) => <li key={peer.deviceId} className="min-w-0">
            <Button type="button" className="h-auto min-h-11 w-full min-w-0 justify-between whitespace-normal px-2.5 py-1.5 text-left" variant="outline" disabled={disabled}
              onClick={() => void connectPeer(peer)}>
              <span className="grid min-w-0 gap-0.5">
                <strong className="break-all text-sm leading-tight">{peer.label || "附近设备"}</strong>
                <span className="text-xs font-normal tabular-nums text-muted-foreground">点击配对并选歌 · 编号 {peer.deviceId.slice(-8)}</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Button>
          </li>)}</ul>}
          {awaiting && <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="m-0 text-muted-foreground">正在连接设备…</p>
            <Button type="button" size="sm" variant="outline" className="text-xs" disabled={!!working}
              onClick={() => void act("nearby_cancel")}>取消</Button>
          </div>}
          {job && <TransferDetails job={job} busy={!!working} verify={(accept) => void act("nearby_verify", accept)}
            decide={() => {}} cancel={() => void act("nearby_cancel")} />}
        </>
      )}
      {error && <p role="alert" className="m-0 text-destructive">{error}</p>}
    </div>
  );
}
