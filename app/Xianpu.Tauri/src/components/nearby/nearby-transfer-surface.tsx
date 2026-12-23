import { invoke } from "@tauri-apps/api/core";
import { ChevronRight, Radio, RefreshCw, Search } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { Score } from "@/score";
import type { Message } from "@/session";
import {
  NearbyContext,
  PERMISSION_ISSUE,
  isPairedSession,
  terminal,
  type NearbySource,
  type Peer,
} from "./nearby-context";
import { PairedSenderPicker } from "./paired-sender-picker";
import { TransferDetails } from "./transfer-details";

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
