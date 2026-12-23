import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { size, type NearbyJob } from "./nearby-context";

export function TransferDetails({ job, busy, verify, decide, cancel }: {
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
