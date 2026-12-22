import { FilePlus2, FolderOpen, Guitar } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export function StudioWelcome({
  busy,
  onImportFile,
  onCreateBlank,
  onOpenTheory,
}: {
  busy: boolean;
  onImportFile: () => void;
  onCreateBlank: () => void;
  onOpenTheory: () => void;
}) {
  return (
    <Card className="studio-welcome">
      <svg className="welcome-neck" viewBox="0 0 480 112" aria-hidden="true">
        {[36, 118, 195, 268, 337, 402, 464].map((x) => (
          <line key={x} x1={x} x2={x} y1="12" y2="100" stroke="currentColor" strokeWidth={x === 36 ? 5 : 1.5} />
        ))}
        {[16, 32, 48, 64, 80, 96].map((y, i) => (
          <line key={y} x2="480" y1={y} y2={y} stroke="currentColor" strokeWidth={1 + i * 0.24} />
        ))}
        {[[77, 32], [157, 64], [232, 80]].map(([x, y], i) => (
          <g key={x}>
            <circle cx={x} cy={y} r="12" fill="var(--brand)" />
            <text x={x} y={y + 4} textAnchor="middle" fill="var(--primary-fg)" fontSize="12" fontWeight="bold">{i + 1}</text>
          </g>
        ))}
      </svg>
      <div className="grid justify-items-center gap-2 px-4">
        <h2 className="text-xl font-semibold">弦笺 · StringNote</h2>
        <p className="text-sm text-muted-foreground">从曲库选一首歌，或开始写一份新谱。</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2 px-4">
        <Button type="button" disabled={busy} onClick={onImportFile}>
          <FolderOpen aria-hidden="true" />导入曲谱
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onCreateBlank}>
          <FilePlus2 aria-hidden="true" />新建曲谱
        </Button>
      </div>
      <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" onClick={onOpenTheory}>
        <Guitar aria-hidden="true" />打开乐理指板
      </Button>
    </Card>
  );
}
