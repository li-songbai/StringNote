import { Keyboard } from "lucide-react";
import { usePlatform } from "@/platform";
import { Button } from "@/components/ui/button";
import { StudioDialog } from "@/components/studio-dialog";

type ShortcutGroup = {
  title: string;
  items: readonly (readonly [string, string])[];
};

function buildGroups(mod: string): ShortcutGroup[] {
  return [
    {
      title: "全局与写谱编曲",
      items: [
        [`${mod}K`, "打开快捷命令面板"],
        [`${mod}1 ~ 4`, "主切换：直达 写谱 / 练曲 / 练功 / 指板"],
        ["F5 / F6 / F7", "单键进出：练曲(F5) / 指板(F6) / 练功(F7)，再按回写谱"],
        [`${mod}S`, "保存到本地曲库"],
        [`${mod}Z / Y`, "撤销 / 重做谱面编辑"],
        ["F2 / Shift+Enter", "原位改词 / 断句（填和弦弹窗内为确认并移至下一字）"],
        ["A–G / R / Delete", "选中字位填和弦 / 复用上一和弦 / 删和弦"],
        [`${mod}C / V / D`, "复制／粘贴本句和弦，或复制到下一句"],
        [`${mod}V`, "在非编辑区域粘贴分享口令"],
        [`${mod}F`, "定位到曲库搜索框"],
        [`${mod}+ / - / 0`, "放大 / 缩小 / 适应谱面"],
        ["?", "打开本快捷键速查卡"],
      ],
    },
    {
      title: "上琴练曲（双手不离琴）",
      items: [
        ["Space", "执行练琴主动作（伴奏 / 滚屏 / 试听谱段）"],
        ["R / Home", "回到循环起点 / 伴奏开头"],
        ["[", "将当前位置设为循环 A 点"],
        ["]", "将当前位置设为循环 B 点并循环"],
        ["\\", "清除当前 A–B 循环"],
        ["E", "直接编辑当前小节 / 改谱"],
        ["PageUp / Down", "多页谱上一页 / 下一页"],
        ["Alt + ← / →", "切换曲库上一首 / 下一首"],
        ["F11 / Esc", "进入 / 退出练琴全屏（Esc 也可停止六线谱试听）"],
      ],
    },
    {
      title: "六线谱（TAB）编辑 & 练功",
      items: [
        ["0–9 / X", "录入品位（支持两位数）或闷音"],
        ["↑ ↓ ← →", "在六弦与拍位格子间移动"],
        ["H / P / S", "击弦 / 勾弦 / 滑音连接"],
        [`${mod}C / V / D`, "复制小节／粘贴小节／复制并追加"],
        ["B / V / T / N", "推弦 / 揉弦 / 点弦 / 泛音"],
        ["M / L / . / > / R", "闷音 / 延音 / 附点 / 重音 / 休止"],
        ["Alt + ↑ / ↓", "同音异弦换把位（保持音高不变）"],
        ["Space / Esc（练功房）", "开始 / 停止跟练（Esc 退出专注视图）"],
      ],
    },
  ];
}

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { macosShell } = usePlatform();
  if (!open) return null;
  const groups = buildGroups(macosShell ? "⌘" : "Ctrl+");

  return (
    <StudioDialog
      label="乐手快捷键速查"
      description="抱琴练曲、快速记谱与六线谱录入常用键位一览（任意页面按 ? 可随时呼出）。"
      icon={Keyboard}
      size="wide"
      layout="fixed"
      editor={{ busy: false }}
      close={onClose}
    >
      <div className="studio-dialog-body grid gap-4 bg-secondary/40 p-5 sm:grid-cols-2 lg:grid-cols-3">
        <details className="col-span-full rounded-md border border-border bg-background p-3 text-xs leading-6">
          <summary className="cursor-pointer font-semibold">第一首谱怎么写？</summary>
          <ol className="mt-2 list-decimal pl-5">
            <li>切到写谱，新建空白曲谱后选择「粘贴 / 输入歌词」。空库也可以直接打开示例或导入文件。</li>
            <li>点歌词字位，输入和弦名并确认。再点已有和弦选指法，试听后确认。</li>
            <li>确认的编辑自动保存到本地曲库。切换曲目后从曲库选回，核对歌词和指法。</li>
            <li>从「导出」选择 PNG 或 PDF 分享谱面，选择曲谱 JSON 保留可编辑内容。</li>
          </ol>
        </details>
        {groups.map((group) => (
          <div key={group.title} className="space-y-2 rounded-xl border border-border bg-card p-3.5">
            <h3 className="m-0 border-b border-border pb-2 text-xs font-bold text-[var(--brand-ink)]">{group.title}</h3>
            <dl className="m-0 space-y-2 text-xs">
              {group.items.map(([keys, desc]) => (
                <div key={keys} className="flex items-start justify-between gap-2.5">
                  <dt className="shrink-0">
                    <kbd className="inline-block rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-foreground">
                      {keys}
                    </kbd>
                  </dt>
                  <dd className="m-0 text-right text-[11.5px] leading-snug text-muted-foreground">{desc}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
      <div className="studio-dialog-footer justify-between gap-3">
        <span className="min-w-0 flex-1 text-[11px] text-muted-foreground">提示：在输入框内打字时单键快捷键不会误触。</span>
        <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={onClose}>关闭</Button>
      </div>
    </StudioDialog>
  );
}
