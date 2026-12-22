import { invoke } from "@tauri-apps/api/core";
import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePlatform } from "@/platform";
import { subscribeAndroidBeforePause } from "@/platform/android";
import { acquireMulticast, renewMulticast, type ReleaseMulticast } from "@/platform/android-multicast";

export type NearbySource = { id: string; revision: number; hasBacking: boolean };
export type TransferKind = "score" | "practicePack";
export type Phase = "verify" | "waiting" | "paired" | "offering" | "offer" | "transfer" | "complete" | "failed" | "cancelled";
export type ItemStatus = "queued" | "offering" | "transferring" | "committed" | "declined" | "aborted" | "failed";
export type Peer = { deviceId: string; label: string };
export type LanInterface = { ip: string; label: string; automatic?: boolean };
export type BatchOfferItem = { itemId: string; kind: TransferKind; title: string; bytes: number };
export type BatchOffer = { batchId: string; items: BatchOfferItem[] };
export type TransferItemRecord = {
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
export type NearbyJob = {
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
export type NearbyStatus = { running: boolean; deviceId?: string | null; job?: NearbyJob | null };
export type NearbyState = {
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
export const PERMISSION_ISSUE = "未允许本地网络访问。可以授权后重试，也能继续用原有的分享方式。";
export const MAX_PACK_AUDIO_BYTES = Math.floor(63.5 * 1024 * 1024);
export const AUTO_ACCEPT_SESSION_CAP = 50;
export const NearbyContext = createContext<NearbyState | null>(null);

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

export function terminal(job?: NearbyJob | null) {
  return !job || job.phase === "complete" || job.phase === "failed" || job.phase === "cancelled";
}

export function isPairedSession(job?: NearbyJob | null) {
  return !!job && (job.phase === "paired" || job.phase === "offering" || (job.phase === "transfer" && !!job.protocolV2));
}

export function size(n: number) {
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
