import { invoke } from "@tauri-apps/api/core";
import { Copy, Image, Radio, ScanLine, Send } from "lucide-react";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { usePlatform } from "@/platform";
import { canvasPng } from "@/print";
import { subscribeAndroidBeforePause } from "@/platform/android";
import { acquireMulticast, type ReleaseMulticast } from "@/platform/android-multicast";
import { writeShareClipboard } from "@/share-code";
import type { Score } from "@/score";
import type { Message } from "@/session";

type Invite = { invite: string; device_id: string; bind_ip?: string; discovery_available?: boolean };
type LanInterface = { ip: string; label: string };
type Incoming = { id: string; title: string; bytes: number };
type ReceiverStatus = { running: boolean; incoming?: Incoming | null; phase?: string };
type Peer = { deviceId: string; label: string };
type DecisionResult = { imported: boolean; title?: string };
type Action = "start" | "scan" | "camera" | "send" | "find" | "accept" | "reject";

const MAX_INVITE_LENGTH = 2048;
const LOCAL_ACCESS_DENIED = "未允许本地网络访问。你可以走原有口令或文件分享。";

// Serialize native listen transitions across closing and reopening the sheet.
// An old sheet's stop cannot race ahead of its own in-flight start.
let transitions: Promise<void> = Promise.resolve();
let sending = false;
function receiverTransition<T>(action: () => Promise<T>): Promise<T> {
  const next = transitions.then(action);
  transitions = next.then(() => undefined, () => undefined);
  return next;
}

function labelSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
    : bytes >= 1024 ? `${Math.ceil(bytes / 1024)} KiB` : `${bytes} 字节`;
}

async function readInviteQr(file: File): Promise<string> {
  if (file.size > 12 * 1024 * 1024) throw new Error("请选择小于 12 MiB 的二维码图片。");
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("无法识别图片。");
    for (const limit of new Set([Math.min(1440, Math.max(bitmap.width, bitmap.height)), 900])) {
      const scale = limit / Math.max(bitmap.width, bitmap.height);
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const text = jsQR(data, width, height, { inversionAttempts: "dontInvert" })?.data.trim();
      if (text && text.length <= MAX_INVITE_LENGTH) return text;
    }
    throw new Error("未识别到连接二维码。");
  } finally {
    bitmap.close();
  }
}

export function LanSharePanel({ score, message, onImported }: {
  score?: Score;
  message: Message;
  onImported?: () => void;
}) {
  const { androidPractice, macosShell } = usePlatform();
  const [mode, setMode] = useState<"send" | "receive">(score ? "send" : "receive");
  const [working, setWorking] = useState<Action>();
  const [detail, setDetail] = useState("");
  const [error, setError] = useState("");
  const [invite, setInvite] = useState("");
  const [peers, setPeers] = useState<Peer[]>();
  const [selectedPeer, setSelectedPeer] = useState<Peer>();
  const [receiver, setReceiver] = useState<Invite>();
  const [interfaces, setInterfaces] = useState<LanInterface[]>();
  const [bindIp, setBindIp] = useState("");
  const [incoming, setIncoming] = useState<Incoming>();
  const [qrSrc, setQrSrc] = useState("");
  const [qrError, setQrError] = useState(false);
  const [stopping, setStopping] = useState(false);
  const qrInput = useRef<HTMLInputElement>(null);

  const alive = useRef(false);
  const action = useRef<Action | undefined>(undefined);
  const wantsReceiver = useRef(false);
  const receiverGeneration = useRef(0);
  const receiverMulticast = useRef<ReleaseMulticast | undefined>(undefined);
  const scanGeneration = useRef(0);
  const cameraAvailable = androidPractice && mode === "send" && !!score;

  useLayoutEffect(() => () => { ++scanGeneration.current; }, [cameraAvailable]);

  async function stopNativeReceiver() {
    try {
      await invoke("lan_stop");
    } finally {
      const release = receiverMulticast.current;
      receiverMulticast.current = undefined;
      await release?.();
    }
  }

  useEffect(() => {
    alive.current = true;
    const stopSession = () => {
      if (!wantsReceiver.current) return;
      wantsReceiver.current = false;
      ++receiverGeneration.current;
      if (alive.current) {
        setReceiver(undefined);
        setIncoming(undefined);
        setDetail("已停止接收，请回到页面后重新开启。");
      }
      void receiverTransition(stopNativeReceiver).catch(() => {});
    };
    const visibility = () => { if (document.hidden) stopSession(); };
    const unsubscribe = androidPractice ? subscribeAndroidBeforePause(stopSession) : undefined;
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", stopSession);
    return () => {
      alive.current = false;
      stopSession();
      unsubscribe?.();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", stopSession);
    };
  }, [androidPractice]);

  useEffect(() => {
    setQrSrc("");
    setQrError(false);
    if (!receiver) return;
    let done = false;
    let url: string | undefined;
    const canvas = document.createElement("canvas");
    void QRCode.toCanvas(canvas, receiver.invite, {
      width: 720,
      margin: 4,
      errorCorrectionLevel: "M",
      color: { dark: "#000000", light: "#FFFFFF" },
    }).then(() => canvasPng(canvas)).then((blob) => {
      if (done) return;
      // Tauri's existing image CSP allows blob: but not data: URLs.
      url = URL.createObjectURL(blob);
      setQrSrc(url);
    }).catch(() => {
      if (!done) setQrError(true);
    });
    return () => {
      done = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [receiver]);

  useEffect(() => {
    if (!receiver) return;
    let dead = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const status = await invoke<ReceiverStatus>("lan_poll");
        if (dead || !wantsReceiver.current) return;
        if (!status.running) {
          wantsReceiver.current = false;
          ++receiverGeneration.current;
          setReceiver(undefined);
          setIncoming(undefined);
          void receiverTransition(stopNativeReceiver).catch(() => {});
          if (!action.current) setDetail(status.phase === "expired" || status.phase === "timeout"
            ? "连接已超时，需要时请重新开启接收。" : "接收已结束。需要继续时，请重新开启。");
          return;
        }
        setIncoming(status.incoming ?? undefined);
      } catch {
        if (dead || !wantsReceiver.current) return;
        wantsReceiver.current = false;
        setIncoming(undefined);
        setReceiver(undefined);
        void receiverTransition(stopNativeReceiver).catch(() => {});
        setError("无法读取接收状态，已停止。可重新开启接收。");
        return;
      }
      timer = window.setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => {
      dead = true;
      window.clearTimeout(timer);
    };
  }, [receiver]);

  function begin(next: Action): boolean {
    if (action.current) return false;
    action.current = next;
    setWorking(next);
    setDetail("");
    setError("");
    return true;
  }

  function end() {
    action.current = undefined;
    if (alive.current) setWorking(undefined);
  }

  async function allowNetwork() {
    if (androidPractice && !await invoke<boolean>("android_local_network")) {
      if (alive.current) setError(LOCAL_ACCESS_DENIED);
      return false;
    }
    return alive.current;
  }

  async function startReceiving() {
    if (stopping || !begin("start")) return;
    const generation = ++receiverGeneration.current;
    try {
      if (!await allowNetwork()) return;
      const available = await invoke<LanInterface[]>("lan_interfaces");
      if (!alive.current || document.hidden || generation !== receiverGeneration.current) return;
      if (!available.length) {
        setError("未找到可用的本地网络。请连到与对方可互访的网络后重试。");
        return;
      }
      setInterfaces(available);
      if (available.length > 1 && !available.some((item) => item.ip === bindIp)) {
        setBindIp("");
        setDetail("检测到多个本地网络，请选择对方也能访问的网络，再开启接收。");
        return;
      }
      const selectedIp = available.length === 1 ? available[0].ip : bindIp;
      wantsReceiver.current = true;
      const session = await receiverTransition(async () => {
        if (!wantsReceiver.current || generation !== receiverGeneration.current) return undefined;
        if (androidPractice) receiverMulticast.current = await acquireMulticast();
        if (!wantsReceiver.current || generation !== receiverGeneration.current) return undefined;
        return invoke<Invite>("lan_start", { bindIp: selectedIp });
      });
      if (!session || !alive.current || generation !== receiverGeneration.current) return;
      setReceiver(session);
    } catch {
      if (!alive.current || generation !== receiverGeneration.current) return;
      wantsReceiver.current = false;
      void receiverTransition(stopNativeReceiver).catch(() => {});
      setError("开启接收失败。请检查本地网络权限和连接。");
    } finally {
      end();
    }
  }

  async function stopReceiving() {
    if (!wantsReceiver.current) return;
    wantsReceiver.current = false;
    ++receiverGeneration.current;
    setStopping(true);
    setReceiver(undefined);
    setIncoming(undefined);
    try {
      await receiverTransition(stopNativeReceiver);
    } catch {
      wantsReceiver.current = true;
      if (alive.current) setError("无法确认接收已停止。可关闭分享面板重试停止。");
      else void receiverTransition(stopNativeReceiver).catch(() => {});
    } finally {
      if (alive.current) setStopping(false);
    }
  }

  async function copyInvite() {
    if (!receiver || !wantsReceiver.current) return;
    try {
      await writeShareClipboard(async () => receiver.invite, macosShell);
      if (alive.current) setDetail("已复制连接口令。只发送给这次要传谱的人。");
    } catch {
      if (alive.current) setError("没能复制连接口令，可让对方选取二维码图片。");
    }
  }

  async function scanInvite(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.item(0);
    input.value = "";
    if (!file || !begin("scan")) return;
    try {
      const decoded = await readInviteQr(file);
      if (alive.current) {
        setInvite(decoded);
        setDetail("已读到二维码，请核对来源后再发送。");
      }
    } catch {
      if (alive.current) setError("无法识别二维码。请选择连接二维码原图，或粘贴连接口令。");
    } finally {
      end();
    }
  }

  async function scanWithCamera() {
    if (!cameraAvailable || !begin("camera")) return;
    const generation = ++scanGeneration.current;
    try {
      // Android requests the camera permission only after this explicit click.
      // No LAN permission or network activity is needed to capture an invite.
      const text = await invoke<string | null>("android_scan_lan_code");
      if (!alive.current || generation !== scanGeneration.current || text === null) return;
      if (typeof text !== "string" || text.length !== 111 || !/^SNLAN1:[A-Za-z0-9_-]{104}$/.test(text)) {
        setError("这不是弦笺的连接二维码。请扫对方局域网接收页的二维码。");
        return;
      }
      setInvite(text);
      setDetail("已填入连接口令。核对来源后再点「发送当前曲谱」。");
    } catch {
      if (alive.current && generation === scanGeneration.current) {
        setError("无法启动或完成扫一扫。请检查相机权限，或改用连接口令、二维码图片。");
      }
    } finally {
      end();
    }
  }

  async function search() {
    if (stopping || !begin("find")) return;
    let release: ReleaseMulticast | undefined;
    try {
      if (!await allowNetwork()) return;
      if (androidPractice) release = await acquireMulticast();
      if (!alive.current || document.hidden) return;
      const found = await invoke<Peer[]>("lan_discover");
      if (alive.current) setPeers(found);
    } catch {
      if (alive.current) setError("没能搜索到设备。已拿到连接口令的话，可以直接发送。");
    } finally {
      await release?.();
      end();
    }
  }

  async function send() {
    const token = invite.trim();
    if (!score || !token || token.length > MAX_INVITE_LENGTH) return;
    if (sending) {
      setError("上一笔还在等待对方确认，请等它结束。");
      return;
    }
    if (!begin("send")) return;
    sending = true;
    try {
      if (!await allowNetwork()) return;
      setDetail("正在发送，请在对方设备上确认接收。等待可能持续一分钟左右。");
      await invoke("lan_send", {
        invite: token,
        score,
        ...(selectedPeer && { expectedDeviceId: selectedPeer.deviceId }),
      });
      if (alive.current) {
        setInvite("");
        setSelectedPeer(undefined);
        setDetail("对方已确认，曲谱已导入。");
      }
      message("局域网曲谱已送达并导入。");
    } catch {
      if (alive.current) {
        setDetail("");
        setError("没有完成发送。检查两台设备能否互访，并确认口令来自所选设备、对方仍在接收。");
      }
    } finally {
      sending = false;
      end();
    }
  }

  async function decide(next: boolean) {
    if (!incoming || !receiver || !begin(next ? "accept" : "reject")) return;
    const id = incoming.id;
    try {
      const result = await invoke<DecisionResult>("lan_decide", { id, accept: next });
      if (alive.current) {
        setIncoming((previous) => previous?.id === id ? undefined : previous);
        setDetail(result.imported ? `已导入《${result.title || incoming.title || "未命名曲谱"}》。` : next ? "曲谱未导入。" : "已拒收。");
      }
      if (result.imported) {
        onImported?.();
        message("已接收并导入曲谱，当前曲目没有切换。");
      }
    } catch {
      if (alive.current) setError(next ? "未能导入，请确认传输没有超时。" : "未能拒收，请确认传输没有超时。");
    } finally {
      end();
    }
  }

  return (
    <div className="grid min-w-0 gap-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 text-muted-foreground">两台设备需在同一可互访网络。只传曲谱，不含伴奏。</p>
        {score && <div className="inline-flex flex-wrap gap-1" role="group" aria-label="传输方向">
          <Button type="button" size="sm" variant="secondary" className="text-xs" aria-pressed={mode === "send"}
            disabled={!!working || stopping} onClick={() => { void stopReceiving(); setMode("send"); setDetail(""); setError(""); }}>
            <Send className="size-3.5" aria-hidden="true" />发送
          </Button>
          <Button type="button" size="sm" variant="secondary" className="text-xs" aria-pressed={mode === "receive"}
            disabled={!!working || stopping} onClick={() => { setMode("receive"); setDetail(""); setError(""); }}>
            <Radio className="size-3.5" aria-hidden="true" />接收
          </Button>
        </div>}
      </div>

      {mode === "send" && score ? (
        <>
          <strong className="truncate text-sm" title={score.Title}>发送《{score.Title || "未命名曲谱"}》</strong>
          {selectedPeer && <div className="flex min-w-0 items-center justify-between gap-2 rounded-lg bg-accent px-2 py-1 text-accent-foreground">
            <p className="m-0 min-w-0 break-words">已选 {selectedPeer.label || "弦笺设备"} · {selectedPeer.deviceId.slice(-8)}，请使用该设备的连接口令。</p>
            <Button type="button" variant="ghost" size="xs" disabled={!!working}
              onClick={() => { setSelectedPeer(undefined); setError(""); }}>清除选择</Button>
          </div>}
          <Textarea className="min-h-12 resize-none text-xs" rows={2} autoCapitalize="off" spellCheck={false}
            aria-label="连接口令" placeholder="粘贴对方接收页的连接口令" maxLength={MAX_INVITE_LENGTH}
            value={invite} disabled={!!working} onChange={(event) => { setInvite(event.target.value); setError(""); }} />
          <div className={cameraAvailable ? "grid grid-cols-3 gap-1.5" : "grid grid-cols-2 gap-2"}>
            <Button type="button" className="min-w-0 px-1.5 text-xs" disabled={!invite.trim() || !!working || stopping} onClick={() => void send()}>发送当前曲谱</Button>
            {cameraAvailable && (
              <Button type="button" className="min-w-0 px-1.5 text-xs" variant="outline" disabled={!!working} onClick={() => void scanWithCamera()}>
                <ScanLine className="size-3.5" aria-hidden="true" />{working === "camera" ? "扫码中…" : "扫一扫"}
              </Button>
            )}
            <Button type="button" className="min-w-0 px-1.5 text-xs" variant="outline" aria-label="选连接二维码图片" disabled={!!working} onClick={() => qrInput.current?.click()}>
              <Image className="size-3.5" aria-hidden="true" />{cameraAvailable ? "选二维码" : "选连接二维码"}
            </Button>
            <input ref={qrInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(event) => void scanInvite(event)} />
          </div>
          <details className="border-t border-border pt-1.5">
            <summary className="cursor-pointer rounded-md py-1 font-medium text-foreground focus-visible:outline-ring">附近设备</summary>
            <div className="grid gap-1.5 pt-1">
              <p className="m-0 text-muted-foreground">可先选设备，但列表不能验证身份。发送仍需对方的连接口令或二维码。</p>
              <Button type="button" size="sm" className="justify-self-start text-xs" variant="outline" disabled={!!working || stopping}
                onClick={() => void search()}>{working === "find" ? "搜索中…" : "搜索正在接收的设备"}</Button>
              {peers && (peers.length
                ? <ul className="m-0 list-none space-y-1 p-0">{peers.map((peer) => (
                  <li key={peer.deviceId}>
                    <Button type="button" className="max-w-full justify-start text-xs" size="sm" variant="secondary" disabled={!!working}
                      aria-pressed={selectedPeer?.deviceId === peer.deviceId}
                      onClick={() => { setSelectedPeer(peer); setError(""); }}>
                      <span className="truncate">{peer.label || "弦笺设备"} · {peer.deviceId.slice(-8)}</span>
                    </Button>
                  </li>
                ))}</ul>
                : <p className="m-0 text-muted-foreground">暂未发现设备。有连接口令或二维码时仍可尝试直连。</p>)}
            </div>
          </details>
        </>
      ) : (
        <>
          {receiver ? (
            <>
              {incoming ? (
                <div className="grid gap-2 rounded-lg border border-[var(--tint-border)] bg-accent p-2.5 text-accent-foreground">
                  <strong className="break-all text-sm" title={incoming.title}>有待接收的曲谱：《{incoming.title || "未命名曲谱"}》</strong>
                  <span>{labelSize(incoming.bytes)} · 导入新曲目，不切换当前曲谱</span>
                  <div className="grid grid-cols-2 gap-2">
                    <Button type="button" className="text-xs" variant="outline" disabled={!!working} onClick={() => void decide(false)}>拒收</Button>
                    <Button type="button" className="text-xs" disabled={!!working} onClick={() => void decide(true)}>接收并导入</Button>
                  </div>
                </div>
              ) : (
                <div className="grid min-w-0 gap-2 min-[520px]:grid-cols-[auto_1fr]">
                  {qrSrc && <img src={qrSrc} className="size-32 justify-self-center rounded-lg border border-border bg-white" alt="局域网连接二维码，仅用于本次配对" />}
                  <div className="grid content-start gap-2">
                    <p className="m-0 text-muted-foreground">{qrError ? "二维码生成失败，可使用连接口令。" : "请发送方选取此连接二维码，或把连接口令发给对方。"}</p>
                    <span className="text-muted-foreground">临时设备编号：{receiver.device_id.slice(-8)}{receiver.bind_ip ? ` · 本机地址 ${receiver.bind_ip}` : ""}</span>
                    {receiver.discovery_available === false && <p className="m-0 text-muted-foreground">附近发现不可用，仍可尝试用连接二维码或口令直连。</p>}
                    <Button type="button" size="sm" className="justify-self-start text-xs" variant="outline" onClick={() => void copyInvite()}>
                      <Copy className="size-3.5" aria-hidden="true" />复制连接口令
                    </Button>
                  </div>
                </div>
              )}
              <Button type="button" size="sm" className="justify-self-start text-xs" variant="outline" disabled={!!working} onClick={() => void stopReceiving()}>停止接收</Button>
            </>
          ) : (
            <>
              <p className="m-0 text-muted-foreground">开启后生成临时连接二维码和口令。只有你确认，曲谱才会导入。退出页面或切到后台会停止接收。</p>
              {interfaces && interfaces.length > 1 && (
                <label className="grid gap-1 text-muted-foreground">
                  接收使用的本地网络
                  <NativeSelect className="w-full" value={bindIp} disabled={!!working}
                    onChange={(event) => setBindIp(event.target.value)}>
                    <NativeSelectOption value="">请选择本机地址</NativeSelectOption>
                    {interfaces.map((item) => <NativeSelectOption key={item.ip} value={item.ip}>{item.label || item.ip}</NativeSelectOption>)}
                  </NativeSelect>
                </label>
              )}
              <Button type="button" className="justify-self-start px-3 text-xs"
                disabled={!!working || stopping || !!(interfaces && interfaces.length > 1 && !bindIp)} onClick={() => void startReceiving()}>
                <ScanLine className="size-3.5" aria-hidden="true" />{working === "start" ? "正在开启…" : stopping ? "正在停止…" : "开启接收"}
              </Button>
            </>
          )}
        </>
      )}
      {detail && <p role="status" className="m-0 text-muted-foreground">{detail}</p>}
      {error && <p role="alert" className="m-0 text-destructive">{error}</p>}
    </div>
  );
}
