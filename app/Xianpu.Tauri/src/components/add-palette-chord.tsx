import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StudioDialog, type DialogFeedback } from "@/components/studio-dialog";
import { parsePaletteFrets, type CustomPaletteChord } from "@/chord-diagram";

export function AddPaletteChord({ keyName, initial, busy, close, save, feedback }: {
  keyName: string;
  initial?: CustomPaletteChord;
  busy: boolean;
  feedback: DialogFeedback;
  close: () => void;
  save: (entry: CustomPaletteChord) => Promise<boolean>;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [frets, setFrets] = useState(initial?.frets?.map((fret) => fret ?? "x").join(" ") ?? "");
  const [error, setError] = useState("");
  return <StudioDialog label={initial ? `自定义「${initial.name}」左手按法` : "加和弦"} close={close} editor={{ busy, feedback }}>
    <form className="grid gap-3 p-4" onSubmit={async (event) => {
      event.preventDefault();
      if (busy || !name.trim()) return;
      try {
        const entry = { key: keyName, name: name.trim().replaceAll("♯", "#").replaceAll("♭", "b"),
          frets: parsePaletteFrets(frets) };
        if (await save(entry)) close();
      } catch (error) {
        setError(String(error instanceof Error ? error.message : error));
      }
    }}>
      <p className="text-sm text-muted-foreground">加入本曲的 {keyName} 调常用和弦。</p>
      <label className="grid gap-1">
        <span>和弦名称</span>
        <Input autoFocus={!initial} readOnly={!!initial} required maxLength={32} placeholder="例如 Cadd9 或 G/B" disabled={busy}
          value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="grid gap-1">
        <span>左手指法（可选，六弦到一弦）</span>
        <Input autoFocus={!!initial} placeholder="例如 x 3 2 0 3 3" disabled={busy}
          value={frets} onChange={(event) => { setError(""); setFrets(event.target.value); }} />
      </label>
      {error && <p role="alert" className="text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={close}>取消</Button>
        <Button type="submit" disabled={busy || !name.trim()}>保存和弦</Button>
      </div>
    </form>
  </StudioDialog>;
}
