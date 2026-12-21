import { Check, Copy, Heart, QrCode } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
// Tauri permits same-origin images, not data: URLs. Keep these small PNGs as bundled files.
import alipay from "@/assets/support-alipay.png?no-inline";
import wechat from "@/assets/support-wechat.png?no-inline";

const contact = "songbai_0112";
const support = [
  { label: "微信支付", image: wechat },
  { label: "支付宝", image: alipay },
] as const;

export function AboutDeveloper() {
  const [copyStatus, setCopyStatus] = useState("");
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const [selected, setSelected] = useState<(typeof support)[number] | null>(null);

  async function copyContact() {
    try {
      await navigator.clipboard.writeText(contact);
      setCopyStatus("已复制微信号");
    } catch {
      setCopyStatus("未能复制，可长按或选中微信号手动复制。");
    }
  }

  return (
    <>
      <section className="settings-card">
        <h3>关于开发者</h3>
        <p>我是弦笺的个人开发者，平时也弹吉他。做这个软件，是想让写谱、看谱和练琴更顺手。如果遇到问题，或者有哪个操作用着不顺，欢迎微信告诉我。</p>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/35 p-3">
          <div className="min-w-0 text-sm">微信：<code className="select-text font-semibold">{contact}</code></div>
          <Button type="button" size="sm" variant="outline" onClick={() => void copyContact()}>
            {copyStatus === "已复制微信号" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            {copyStatus === "已复制微信号" ? "已复制" : "复制微信号"}
          </Button>
        </div>
        <span role="status" className={copyStatus && copyStatus !== "已复制微信号" ? "text-xs text-muted-foreground" : "sr-only"}>
          {copyStatus}
        </span>
      </section>
      <section className="settings-card">
        <h3 className="flex items-center gap-2"><Heart className="size-4 text-primary" aria-hidden="true" />支持弦笺</h3>
        <p>如果弦笺帮到了你，愿意的话，可以请我喝杯咖啡。随意就好，不影响软件使用。谢谢你用弦笺！</p>
        <div className="flex flex-wrap gap-2">
          {support.map((method) => (
            <Button key={method.label} type="button" variant={selected === method ? "secondary" : "outline"}
              aria-expanded={selected === method} aria-pressed={selected === method}
              onClick={() => {
                setFailedImage(null);
                setSelected((current) => current === method ? null : method);
              }}>
              <QrCode aria-hidden="true" />{method.label}
            </Button>
          ))}
        </div>
        {selected && (
          <figure className="m-0 grid justify-items-center gap-2 rounded-xl border border-border bg-muted/35 p-3">
            {failedImage === selected.image ? (
              <figcaption role="status" className="text-center text-sm text-muted-foreground">
                二维码未能加载。收起后再点开试试。
              </figcaption>
            ) : (
              <>
                <img key={selected.image} src={selected.image} alt={selected.label + "赞赏收款码"}
                  onError={() => setFailedImage(selected.image)}
                  width={256} height={256} className="aspect-square h-auto w-full max-w-64 rounded bg-white" />
                <figcaption className="text-center text-xs text-muted-foreground">
                  用{selected.label === "微信支付" ? "微信" : "支付宝"}扫一扫；在同一台手机上可截图后从相册识别。
                </figcaption>
              </>
            )}
          </figure>
        )}
      </section>
    </>
  );
}
