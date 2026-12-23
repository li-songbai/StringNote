import { Button } from "@/components/ui/button";
import type { TabSection } from "@/tab";

export function TabBlockBar({
  sourceBlock,
  blockPicks,
  blockRange,
  selectedBar,
  blockHint,
  busy,
  hasBacking,
  androidPractice,
  onPickEdge,
  onCopyBlock,
  onInsertBlock,
  onReset,
}: {
  sourceBlock?: { track: TabSection; range: [number, number] };
  blockPicks?: { first: number; last?: number };
  blockRange?: [number, number];
  selectedBar: number;
  blockHint: string;
  busy: boolean;
  hasBacking: boolean;
  androidPractice: boolean;
  onPickEdge: (edge: "first" | "last") => void;
  onCopyBlock: () => void;
  onInsertBlock: () => void;
  onReset: () => void;
}) {
  return (
    <section className="grid min-w-0 gap-1.5 rounded-lg border border-border bg-secondary/55 px-2 py-1.5"
      aria-label="复制连续小节">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span role="status" className="min-w-0 flex-1 text-xs font-semibold">
          {sourceBlock ? `已复制第 ${sourceBlock.range[0] + 1}–${sourceBlock.range[1] + 1} 小节 · 插到第 ${selectedBar + 1} 小节后`
            : blockPicks?.last !== undefined && !blockRange ? "请选择 2–64 个连续小节"
            : blockRange ? `已选第 ${blockRange[0] + 1}–${blockRange[1] + 1} 小节`
            : blockPicks ? `起点：第 ${blockPicks.first + 1} 小节，请再选终点`
            : "在谱面点选起止小节"}
        </span>
        {!sourceBlock && <>
          <Button type="button" size="sm" variant="outline" onClick={() => onPickEdge("first")} disabled={busy}>设当前为起点</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => onPickEdge("last")} disabled={busy || !blockPicks}>设当前为终点</Button>
          <Button type="button" size="sm" onClick={onCopyBlock} disabled={!blockRange || busy}>复制所选小节</Button>
        </>}
        {sourceBlock && <Button type="button" size="sm" onClick={onInsertBlock} disabled={busy}>插到当前小节后</Button>}
        {(sourceBlock || blockPicks) && <Button type="button" size="sm" variant="ghost" disabled={busy}
          onClick={onReset}>重选</Button>}
      </div>
      <p className="m-0 text-xs text-muted-foreground">{sourceBlock
        ? `先点目标小节，再按插入。不覆盖原小节。${hasBacking ? "伴奏文件不变，插入后需核对同步。" : ""}`
        : androidPractice ? "点两次选范围；也可以用当前小节设起止。"
        : "点两次选范围，也支持 Shift＋点击；不改变 A–B 试听范围。"}</p>
      {blockHint && <p role="status" className="m-0 text-xs text-muted-foreground">{blockHint}</p>}
    </section>
  );
}
