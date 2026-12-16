import { invoke } from "@tauri-apps/api/core";
import { ArrowDownToLine, ChevronRight, Guitar, Radio, RefreshCw, Search, ShieldCheck } from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { StudioDialog } from "@/components/studio-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePlatform } from "@/platform";
import { subscribeAndroidBeforePause } from "@/platform/android";
import { acquireMulticast, renewMulticast, type ReleaseMulticast } from "@/platform/android-multicast";
import type { Score } from "@/score";
import type { Message } from "@/session";

export type NearbySource = { id: string; revision: number; hasBacking: boolean };
type TransferKind = "score" | "practicePack";
type Phase = "verify" | "waiting" | "offer" | "transfer" | "complete" | "failed" | "cancelled";
type Peer = { deviceId: string; label: string };
type LanInterface = { ip: string; label: string; automatic?: boolean };
type NearbyJob = {
  id: string;
  direction: "send" | "receive";
  phase: Phase;
  code?: string | null;
  title?: string | null;
  kind?: TransferKind | null;
  bytes?: number | null;
  transferred?: number | null;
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
  const [foreground, setForeground] = useState(() => !document.hidden && (androidPractice || document.hasFocus()));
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
    const activate = () => { if (!document.hidden && (androidPractice || document.hasFocus())) setForeground(true); };
    const visibility = () => { if (document.hidden) pause(); else activate(); };
    const unsub = androidPractice ? subscribeAndroidBeforePause(pause) : undefined;
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", activate);
    window.addEventListener("focus", activate);
    if (!androidPractice) window.addEventListener("blur", pause);
    return () => {
      mounted.current = false;
      unsub?.();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("pageshow", activate);
      window.removeEventListener("focus", activate);
      window.removeEventListener("blur", pause);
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
        timer = window.setTimeout(() => void refresh(), 700);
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
      if (!document.hidden && (androidPractice || document.hasFocus())) setForeground(true);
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
      // Recheck once at the action boundary, not just the cached status shown
      // by the 700 ms poll; a pairing request may have arrived in between.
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
    <p className="m-0 text-muted-foreground">请和对方屏幕当面核对，不同或看不到就不要继续。</p>
    <div className="tabular-nums rounded-lg bg-accent p-2 text-center text-xl font-bold tracking-widest text-accent-foreground"
      role="status">{code ? `${code.slice(0, 4)} ${code.slice(4)}` : "等待核对码…"}</div>
    <div className="grid grid-cols-2 gap-2">
      <Button type="button" className="px-2 text-xs" disabled={busy || !code} onClick={() => verify(true)}>两边一致</Button>
      <Button type="button" className="px-2 text-xs" variant="outline" disabled={busy} onClick={() => verify(false)}>不一致，取消</Button>
    </div>
  </div>;
  if (job.phase === "offer" && job.direction === "receive") return <div className="grid gap-2 text-xs">
    <strong className="break-words text-sm text-foreground">{job.title || "未命名曲谱"}</strong>
    <p className="m-0 text-muted-foreground">{label}{typeof job.bytes === "number" ? ` · ${size(job.bytes)}` : ""}。导入为新曲目，不替换当前曲谱。</p>
    <div className="grid grid-cols-2 gap-2">
      <Button type="button" className="px-2 text-xs" disabled={busy} onClick={() => decide(true)}>接收并导入</Button>
      <Button type="button" className="px-2 text-xs" variant="outline" disabled={busy} onClick={() => decide(false)}>拒收</Button>
    </div>
  </div>;
  if (job.phase === "transfer") return <div className="grid gap-2 text-xs">
    <p role="status" className="m-0 font-semibold text-foreground">{job.direction === "receive" ? "正在接收" : "正在发送"}{label}{pct !== undefined ? ` · ${pct}%` : "…"}</p>
    <progress max={100} value={pct} className="h-2 w-full accent-[var(--brand)]" aria-label="传输进度" />
    <Button type="button" className="justify-self-start px-2 text-xs" variant="outline" disabled={busy} onClick={cancel}>取消传输</Button>
  </div>;
  if (job.phase === "complete") return <p role="status" className="m-0 text-xs text-foreground">{job.direction === "send" ? "已送达，对方已导入曲谱。" : "已导入曲库。"}</p>;
  if (job.phase === "failed") return <p role="alert" className="m-0 text-xs text-destructive">传输未完成。请确认两台设备在同一可互访网络，再重试。</p>;
  if (job.phase === "cancelled") return <p role="status" className="m-0 text-xs text-muted-foreground">已取消传输。</p>;
  return <div className="grid gap-2 text-xs">
    <p role="status" className="m-0 text-muted-foreground">正在等待对方确认…</p>
    <Button type="button" className="justify-self-start px-2 text-xs" variant="outline" disabled={busy} onClick={cancel}>取消传输</Button>
  </div>;
}

export function NearbyIncomingPrompt({ busy = false, onImported, message }: {
  busy?: boolean;
  onImported: () => void;
  message: Message;
}) {
  const context = useContext(NearbyContext);
  const job = context?.status.job;
  const lastImported = useRef("");
  const lastFailed = useRef("");
  const [pending, setPending] = useState<string>();
  const [suppress, setSuppress] = useState("");
  const [actionError, setActionError] = useState("");
  useEffect(() => {
    if (job?.direction !== "receive") return;
    if (job.phase === "complete" && job.imported === true && lastImported.current !== job.id) {
      lastImported.current = job.id;
      onImported();
      message(job.kind === "practicePack" ? "已接收并导入曲谱和伴奏。" : "已接收并导入曲谱。");
    } else if (job.phase === "failed" && lastFailed.current !== job.id) {
      lastFailed.current = job.id;
      message("附近传输未完成，没有导入曲谱。", true);
    }
  }, [job, message, onImported]);
  useEffect(() => { setActionError(""); }, [job?.id]);

  async function act(command: string, accept?: boolean) {
    if (!job || pending) return;
    setPending(job.id);
    setActionError("");
    try {
      await invoke(command, { id: job.id, ...(accept !== undefined && { accept }) });
      if (command === "nearby_cancel" || accept === false) setSuppress(job.id);
    } catch {
      setActionError("操作未完成，请检查连接后重试。");
    } finally {
      setPending(undefined);
    }
  }

  if (!job || job.direction !== "receive" || terminal(job) || job.id === suppress) return null;
  return <StudioDialog label="附近设备传来分享" className="android-tool-dialog" close={() => void act("nearby_cancel")}>
    <section className="grid max-h-[84dvh] gap-2.5 overflow-y-auto bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-sm font-bold text-foreground">附近设备传来分享</h2>
        <Button type="button" size="sm" variant="ghost" className="text-xs" disabled={!!pending} onClick={() => void act("nearby_cancel")}>关闭</Button>
      </div>
      <TransferDetails job={job} busy={!!pending || (busy && job.phase === "offer")}
        verify={(accept) => void act("nearby_verify", accept)} decide={(accept) => void act("nearby_decide", accept)}
        cancel={() => void act("nearby_cancel")} />
      {busy && job.phase === "offer" && <p className="m-0 text-xs text-muted-foreground">当前曲库有操作正在完成，稍后再接收或关闭拒绝。</p>}
      {actionError && <p role="alert" className="m-0 text-xs text-destructive">{actionError}</p>}
    </section>
  </StudioDialog>;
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
  const [kind, setKind] = useState<TransferKind>("score");
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");
  const [ownId, setOwnId] = useState("");
  const live = useRef(false);
  const announced = useRef("");
  const myId = useRef("");
  const current = useRef(existing);
  current.current = existing;

  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      const id = myId.current;
      if (id && (current.current?.id !== id || !terminal(current.current))) {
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
    // The user intentionally entered the nearby panel and already opted in.
    void refresh();
  }, [running]);

  async function start(peer: Peer) {
    if (!running || !terminal(existing) || !score || !source || working) return;
    setWorking("send");
    setError("");
    const payload = source.hasBacking ? kind : "score";
    try {
      const { id } = await invoke<{ id: string }>("nearby_send", {
        deviceId: peer.deviceId, kind: payload, id: source.id, revision: source.revision,
        ...(payload === "score" && { score }),
      });
      if (!live.current) { await invoke("nearby_cancel", { id }).catch(() => {}); return; }
      myId.current = id;
      setOwnId(id);
    } catch {
      if (live.current) setError("没能联系到这台设备。确认对方仍在前台，再刷新附近设备。");
    } finally {
      if (live.current) setWorking("");
    }
  }

  async function act(command: "nearby_verify" | "nearby_cancel", accept?: boolean) {
    if (!ownId || working || (command === "nearby_verify" && existing?.id !== ownId)) return;
    setWorking(command);
    setError("");
    try { await invoke(command, { id: ownId, ...(accept !== undefined && { accept }) }); }
    catch { if (live.current) setError("操作未完成，请重试。"); }
    finally { if (live.current) setWorking(""); }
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
    } catch (error) {
      if (live.current) setNameError(error instanceof Error ? error.message : "没能保存设备名称，请重试。");
    } finally {
      if (live.current) setSavingName(false);
    }
  }
  const ordered = [...(peers ?? [])].sort((a, b) => a.label.localeCompare(b.label, "zh-CN") || a.deviceId.localeCompare(b.deviceId));
  const job = existing?.id === ownId ? existing : undefined;
  const awaiting = !!ownId && !job;
  const disabled = !!working || awaiting || !terminal(existing);
  const selectedKind = source?.hasBacking ? kind : "score";

  return (
    <div className="grid min-w-0 gap-2 rounded-lg bg-secondary/45 p-2.5 text-xs">
      <label className="flex min-w-0 items-center gap-2 rounded-lg px-1 py-1 font-semibold text-foreground">
        <input type="checkbox" className="size-4 shrink-0 accent-[var(--brand)]" checked={context.enabled} disabled={context.busy}
          onChange={(event) => void context.changeEnabled(event.target.checked)} />
        <span>允许附近设备发现</span>
      </label>
      <p className="m-0 text-muted-foreground">只在弦笺前台、同一可互访网络中可见。关闭发现或切到后台即停止。</p>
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
          <div className="flex flex-wrap gap-1.5">
            <Button type="submit" size="sm" disabled={savingName}>保存名称</Button>
            <Button type="button" size="sm" variant="ghost" disabled={savingName} onClick={() => setEditingName(false)}>取消</Button>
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
          <select aria-label="当前网络" value={context.chosenIp} className="min-w-0 rounded-md border border-border bg-card px-2 py-1.5 text-foreground"
            disabled={context.busy || disabled || (!running && !context.issue)}
            onChange={(event) => void context.changeNetwork(event.target.value)}>
            <option value="">{context.interfaces.find((entry) => entry.automatic)?.label
              ? "自动 · " + context.interfaces.find((entry) => entry.automatic)?.label
              : "请选择 Wi-Fi 或网线"}</option>
            {context.interfaces.map((entry) => <option key={entry.ip} value={entry.ip}>{entry.label || entry.ip}</option>)}
          </select>
        </label>
      )}

      {running && score && source && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border/70 pt-2">
            <strong className="text-foreground">发给附近设备</strong>
            <Button type="button" size="sm" variant="ghost" className="gap-1 px-2 text-xs" disabled={disabled}
              onClick={() => void refresh()}><RefreshCw className="size-3.5" aria-hidden="true" />刷新设备</Button>
          </div>
          {source.hasBacking && <div className="flex flex-wrap gap-1.5" role="group" aria-label="发送内容">
            <Button type="button" size="sm" className="text-xs" aria-pressed={selectedKind === "score"}
              disabled={disabled} onClick={() => setKind("score")} variant={selectedKind === "score" ? "secondary" : "outline"}>仅曲谱</Button>
            <Button type="button" size="sm" className="text-xs" aria-pressed={selectedKind === "practicePack"}
              disabled={disabled} onClick={() => setKind("practicePack")} variant={selectedKind === "practicePack" ? "secondary" : "outline"}><Guitar className="size-3.5" aria-hidden="true" />曲谱与伴奏</Button>
          </div>}
          {!disabled && peers?.length === 0 && <p className="m-0 flex items-center gap-1.5 text-muted-foreground">
            <Search className="size-3.5 shrink-0" aria-hidden="true" />还没有发现设备，请让对方开启发现并保持前台。
          </p>}
          {!!ordered.length && <ul className="m-0 grid max-h-36 list-none gap-1 overflow-y-auto p-0">{ordered.map((peer) => <li key={peer.deviceId} className="min-w-0">
            <Button type="button" className="h-auto min-h-11 w-full min-w-0 justify-between whitespace-normal px-2.5 py-1.5 text-left" variant="outline" disabled={disabled}
              onClick={() => void start(peer)}>
              <span className="grid min-w-0 gap-0.5">
                <strong className="break-all text-sm leading-tight">{peer.label || "附近设备"}</strong>
                <span className="text-xs font-normal tabular-nums text-muted-foreground">编号 {peer.deviceId.slice(-8)}</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Button>
          </li>)}</ul>}
          {awaiting && <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="m-0 text-muted-foreground">正在连接设备…</p>
            <Button type="button" size="sm" variant="outline" className="text-xs" disabled={!!working}
              onClick={() => void act("nearby_cancel")}>取消传输</Button>
          </div>}
          {job && <TransferDetails job={job} busy={!!working} verify={(accept) => void act("nearby_verify", accept)}
            decide={() => {}} cancel={() => void act("nearby_cancel")} />}
        </>
      )}
      {running && !source && <p className="m-0 flex items-center gap-1.5 text-muted-foreground"><ArrowDownToLine className="size-3.5 shrink-0" aria-hidden="true" />可接收分享，打开一首曲谱后可以发送。</p>}
      {error && <p role="alert" className="m-0 text-destructive">{error}</p>}
    </div>
  );
}
