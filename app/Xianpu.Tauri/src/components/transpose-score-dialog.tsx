import { useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { KeyControl } from "@/components/score-header";
import { StudioDialog, type DialogFeedback } from "@/components/studio-dialog";
import type { Transpose } from "@/session";

export function TransposeScoreDialog({ currentKey, busy, close, transpose, feedback }: {
  currentKey: string;
  busy: boolean;
  feedback: DialogFeedback;
  close: () => void;
  transpose: (edit: Transpose) => Promise<unknown>;
}) {
  const [fromKey, setFromKey] = useState(currentKey);
  const [toKey, setToKey] = useState("");
  const sameKey = Boolean(fromKey && toKey && fromKey === toKey);
  return (
    <StudioDialog
      close={close}
      label="按调名批量移调"
      description="按调性关系同步转换全曲歌词和弦，保留歌词与六线谱排版，支持撤销。"
      icon={ArrowLeftRight}
      editor={{ busy, feedback }}
    >
      <form className="grid gap-4 p-5" onSubmit={async (event) => {
        event.preventDefault();
        if (!busy && fromKey && toKey && fromKey !== toKey && await transpose({ kind: "keys", fromKey, toKey })) close();
      }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <KeyControl variant="form" label="当前和弦调" value={fromKey} empty="请选择" busy={busy} onChange={setFromKey} />
          <KeyControl variant="form" label="目标选调" value={toKey} empty="请选择" busy={busy} onChange={setToKey} />
        </div>
        {sameKey && <p className="m-0 text-xs text-muted-foreground">当前和弦调与目标选调相同，请选择另一个目标调。</p>}
        <div className="studio-dialog-actions">
          <Button type="button" variant="outline" disabled={busy} onClick={close}>取消</Button>
          <Button type="submit" disabled={busy || !fromKey || !toKey || sameKey}>确定移调</Button>
        </div>
      </form>
    </StudioDialog>
  );
}
