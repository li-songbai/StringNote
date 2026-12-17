import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type ReactNode } from "react";

import { selectedVoicing, validVoicing, type CustomPaletteChord, type Voicing, type Voicings } from "@/chord-diagram";
import type { GuitarTone } from "@/session";
import { Button } from "@/components/ui/button";
import { AddPaletteChord } from "./add-palette-chord";
import { StudioDialog, type DialogFeedback } from "./studio-dialog";

export function FingeringAssist({ name, keyName, cached, existing, nonstandard, capo, tone,
  busy, feedback, close, apply, preview, manualFirst = false }: {
  name: string;
  keyName: string;
  cached?: Voicing[];
  existing?: Voicing;
  nonstandard: boolean;
  capo: string;
  tone: GuitarTone;
  busy: boolean;
  feedback: DialogFeedback;
  close: () => void;
  apply: (entry: CustomPaletteChord, reuse?: boolean) => Promise<boolean>;
  preview: (shape: Voicing) => ReactNode;
  manualFirst?: boolean;
}) {
  const [manual, setManual] = useState(manualFirst);
  const [lookup, setLookup] = useState<{ name: string; options: Voicing[]; failed?: boolean }>();
  const [picked, setPicked] = useState("");
  const [reuse, setReuse] = useState(false);
  const [saving, setSaving] = useState(false);
  const [audioError, setAudioError] = useState("");
  useEffect(() => {
    if (nonstandard || cached?.length || manual) return;
    let active = true;
    void invoke<Voicings>("score_chord_voicings", { names: [name] })
      .then(result => { if (active) setLookup({ name, options: result[name] ?? [] }); })
      .catch(() => { if (active) setLookup({ name, options: [], failed: true }); });
    return () => { active = false; };
  }, [name, cached, manual, nonstandard]);
  const complete = lookup?.name === name ? lookup : undefined;
  const options = (nonstandard ? [] : cached?.length ? cached : complete?.options ?? [])
    .filter(shape => validVoicing(shape) && shape.frets.every(f => (f ?? 0) <= 24));
  const selected = options.find(shape => shape.id === picked) ?? options[0] ?? selectedVoicing(undefined, existing?.id);
  const locked = busy || saving;
  const write = async (entry: CustomPaletteChord, include?: boolean) => {
    if (locked) return false;
    setSaving(true);
    try { return await apply(entry, include); } finally { setSaving(false); }
  };

  if (manual) return <AddPaletteChord keyName={keyName} initial={{
    key: keyName, name, frets: selected?.frets ?? null, fingers: selected?.fingers
  }} placementOnly nonstandardTuning={nonstandard} capo={capo} tone={tone}
    busy={locked} feedback={feedback} close={close} save={write} />;

  const waiting = !nonstandard && !cached?.length && !complete;
  async function audition() {
    if (!selected || nonstandard) return;
    setAudioError("");
    try { await invoke("audition_score_chord", { frets: selected.frets, capo, tone }); }
    catch (err) { setAudioError("试听失败：" + String(err)); }
  }

  return <StudioDialog label={name + " · 补指法图"} description="只补当前这一处，不改和弦名称。"
    editor={{ busy: locked, feedback }} close={close}>
    <div className="grid gap-3 p-4">
      {options.length > 0 ? <>
        <div className="grip-grid" role="group" aria-label="可用指法">
          {options.map((shape, index) => <button type="button" key={shape.id} disabled={locked}
            aria-pressed={shape.id === selected?.id} onClick={() => setPicked(shape.id)}
            className="grid min-w-0 justify-items-center gap-1 rounded-md border border-border p-2 text-sm hover:bg-muted aria-pressed:border-primary aria-pressed:bg-accent [&_svg]:max-w-full">
            <span>{shape.suggestionOnly ? "常用候选" : shape.family ? shape.family + " 型" : "指法 " + (index + 1)}</span>
            {preview(shape)}
          </button>)}
        </div>
        <label className="flex min-h-9 items-center gap-2 text-sm">
          <input type="checkbox" checked={reuse} disabled={locked} onChange={event => setReuse(event.target.checked)} />
          同时加入常用候选（不会替换已有指法）
        </label>
      </> : <p className="text-sm text-muted-foreground" role="status">
        {nonstandard ? "本曲含非标准调弦，暂不推荐标准调弦指法。可按你的调弦手画。"
          : waiting ? "正在查找可用指法…" : complete?.failed ? "指法查询失败，仍可手画。"
          : "暂时没有可用的把位。可以自己按六根弦画一个。"}
      </p>}
      {audioError && <p role="alert" className="text-xs text-destructive">{audioError}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={locked} onClick={() => setManual(true)}>手画指法</Button>
        {options.length > 0 && selected && <>
          <Button type="button" size="sm" variant="outline" disabled={locked} onClick={() => void audition()}>试听所选指法</Button>
          <Button type="button" size="sm" disabled={locked} onClick={async () => {
            const applied = await write({ key: keyName, name, frets: selected.frets, fingers: selected.fingers }, reuse);
            if (applied) close();
          }}>应用到这一处</Button>
        </>}
      </div>
    </div>
  </StudioDialog>;
}
