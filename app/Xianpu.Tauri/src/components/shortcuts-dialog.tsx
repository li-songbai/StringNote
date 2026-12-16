import { Keyboard, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StudioDialog } from "@/components/studio-dialog";

type ShortcutGroup = {
  title: string;
  items: readonly (readonly [string, string])[];
};

const groups: ShortcutGroup[] = [
  {
    title: "全局与写谱编曲",
    items: [
      ["Ctrl / ⌘ + K", "打开快捷命令面板"],
      ["Ctrl / ⌘ + 1 ~ 4", "切换 写谱 / 练曲 / 练功 / 指板"],
      ["F5 ~ F8", "快速进入或退出对应工作区"],
      ["Ctrl / ⌘ + S", "保存到本地曲库"],
      ["Ctrl / ⌘ + Z / Y", "撤销 / 重做谱面编辑"],
      ["F2 / Shift + Enter", "原位改词 / 光标处断句"],
      ["A – G / Delete", "选中字位填和弦 / 删和弦"],
      ["Ctrl / ⌘ + C / V / D", "谱面上复制／粘贴本句和弦，或把和弦复制到下一句"],
      ["Ctrl / ⌘ + V", "在非编辑区域粘贴分享口令"],
      ["Ctrl / ⌘ + F", "定位到曲库搜索框"],
      ["Ctrl / ⌘ + + / - / 0", "放大 / 缩小 / 适应谱面"],
      ["?", "打开本快捷键速查卡"],
    ],
  },
  {
    title: "上琴练曲（双手不离琴）",
    items: [
      ["Space", "播放 / 暂停伴奏（或启停滚屏）"],
      ["R / Home", "回到循环起点 / 伴奏开头"],
      ["[", "将当前位置设为循环 A 点"],
      ["]", "将当前位置设为循环 B 点并循环"],
      ["\\", "清除当前 A–B 循环"],
      ["Alt + ← / →", "切换曲库上一首 / 下一首"],
      ["F11 / Esc", "进入 / 退出练琴全屏"],
    ],
  },
  {
    title: "六线谱（TAB）编辑 & 练功",
    items: [
      ["0 – 9 / X", "录入品位（支持两位数）或闷音"],
      ["↑ ↓ ← →", "在六弦与拍位格子间移动"],
      ["H / P / S", "击弦 / 勾弦 / 滑音连接"],
      ["Ctrl / ⌘ + C / V / D", "复制小节／粘贴小节／复制并追加"],
      ["B / V / T / N", "推弦 / 揉弦 / 点弦 / 泛音"],
      ["M / L / . / > / R", "闷音 / 延音 / 附点 / 重音 / 休止"],
      ["Alt + ↑ / ↓", "同音异弦换把位（保持音高不变）"],
      ["Space（练功房）", "开始 / 停止指板跟练"],
    ],
  },
];

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;

  return (
    <StudioDialog label="弦笺快捷键速查" close={onClose}>
      <section className="flex max-h-[82vh] flex-col overflow-hidden bg-card">
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-[var(--tint-border)] bg-accent text-accent-foreground">
              <Keyboard className="size-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="m-0 text-sm font-bold text-foreground">弦笺 · 乐手快捷键速查</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                抱琴练曲、快速记谱与六线谱录入常用键位一览（任意页面按 <kbd className="rounded border border-border bg-secondary px-1 font-mono text-[10px]">?</kbd> 可随时呼出）
              </p>
            </div>
          </div>
          <Button type="button" size="sm" variant="ghost" aria-label="关闭快捷键速查" className="h-8 w-8 p-0 text-muted-foreground" onClick={onClose}>
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>

        <div className="grid flex-1 gap-4 overflow-y-auto bg-secondary/40 p-5 md:grid-cols-3">
          {groups.map((group) => (
            <div key={group.title} className="space-y-2 rounded-xl border border-border bg-card p-3.5">
              <h3 className="m-0 border-b border-border pb-2 text-xs font-bold text-primary">{group.title}</h3>
              <dl className="m-0 space-y-2 text-xs">
                {group.items.map(([keys, desc]) => (
                  <div key={keys} className="flex items-start justify-between gap-2">
                    <dt className="shrink-0">
                      <kbd className="inline-block rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-foreground">
                        {keys}
                      </kbd>
                    </dt>
                    <dd className="m-0 text-right text-[11.5px] text-muted-foreground">{desc}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between border-t border-border bg-card px-5 py-3">
          <span className="text-[11px] text-muted-foreground">提示：在输入框内打字时单键快捷键不会误触。</span>
          <Button type="button" size="sm" variant="outline" onClick={onClose}>关闭</Button>
        </div>
      </section>
    </StudioDialog>
  );
}
