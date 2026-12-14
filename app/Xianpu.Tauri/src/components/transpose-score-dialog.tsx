import { useState } from "react";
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
  return <StudioDialog close={close} label="按调名批量移调" editor={{ busy, feedback }}>
    <form className="grid gap-3 p-4" onSubmit={async (event) => {
      event.preventDefault();
      if (!busy && fromKey && toKey && fromKey !== toKey && await transpose({ kind: "keys", fromKey, toKey })) close();
    }}>
      <KeyControl label="当前和弦调" value={fromKey} empty="请选择" busy={busy} onChange={setFromKey} />
      <KeyControl label="目标选调" value={toKey} empty="请选择" busy={busy} onChange={setToKey} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={close}>取消</Button>
        <Button type="submit" disabled={busy || !fromKey || !toKey || fromKey === toKey}>确定移调</Button>
      </div>
    </form>
  </StudioDialog>;
}
