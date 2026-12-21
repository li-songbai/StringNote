import { AndroidDisclosure } from "@/platform/android-disclosure";
import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Score } from "@/score";

export type ScoreHeaderEdit =
  | { kind: "originalKey" | "selectedKey"; value: string }
  | { kind: "capo"; fret: number }
  | { kind: "bpm"; value: number };

const notes = ["C", "C#", "Db", "D", "D#", "Eb", "E", "F", "F#", "Gb", "G", "G#", "Ab", "A", "A#", "Bb", "B"];
const EMPTY_VALUE = "__empty__";

export function KeyControl({ label, value, empty, busy, variant = "pill", onChange }: {
  label: string;
  value: string;
  empty: string;
  busy: boolean;
  variant?: "pill" | "form";
  onChange: (value: string) => void;
}) {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const isLegacyValue = value && !notes.includes(value) && !notes.some((note) => value === `${note}m`);
  const select = (
    <Select value={value || EMPTY_VALUE} disabled={busy} onValueChange={(next) => onChange(next === EMPTY_VALUE ? "" : next)}>
      <SelectTrigger ref={(node) => { if (node) setDialog(node.closest("dialog")); }}
        size={variant === "form" ? "default" : "sm"} aria-label={label}
        className={variant === "form" ? "studio-select-control h-9 w-full justify-between" : "score-header-select"}>
        <SelectValue placeholder={empty} />
      </SelectTrigger>
      <SelectContent portalContainer={dialog} position="popper" sideOffset={6} collisionPadding={10} className="studio-control-menu max-h-72">
        <SelectItem value={EMPTY_VALUE}>{empty}</SelectItem>
        {isLegacyValue && <SelectItem value={value}>{value}</SelectItem>}
        <SelectGroup>
          <SelectLabel className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">大调</SelectLabel>
          {notes.map((note) => <SelectItem key={note} value={note}>{note}</SelectItem>)}
        </SelectGroup>
        <SelectGroup>
          <SelectLabel className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">小调</SelectLabel>
          {notes.map((note) => <SelectItem key={`${note}m`} value={`${note}m`}>{note}m</SelectItem>)}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
  if (variant === "form") {
    return <label className="grid gap-1.5 text-xs font-medium text-foreground">
      <span>{label}</span>
      {select}
    </label>;
  }
  return <div className="score-header-field">
    <span>{label}</span>
    {select}
  </div>;
}

function HeaderText({ label, value, busy, required, onInvalid, save }: {
  label: string;
  value: string;
  busy: boolean;
  required?: boolean;
  onInvalid?: (notice: string) => void;
  save: (value: string) => Promise<Score | undefined>;
}) {
  const [draft, setDraft] = useState(value);
  const canceled = useRef(false);
  useEffect(() => setDraft(value), [value]);
  return <input aria-label={label} placeholder={label} title="Enter 保存，Esc 取消"
    value={draft} readOnly={busy} onChange={(event) => setDraft(event.target.value)}
    onBlur={async () => {
      if (canceled.current) { canceled.current = false; return; }
      const clean = draft.trim();
      if (busy) { setDraft(value); return; }
      if (required && !clean) {
        setDraft(value);
        onInvalid?.(`${label}不能为空，已恢复原值。`);
        return;
      }
      setDraft(clean);
      if (clean !== value && !await save(clean)) setDraft(value);
    }}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
      event.preventDefault();
      if (event.key === "Escape") { canceled.current = true; setDraft(value); }
      event.currentTarget.blur();
    }} />;
}

export function ScoreHeader({ score, busy, paged, compactAndroid = false, save, saveText, openHarmony, openTranspose, transposeSemitone }: {
  score: Score;
  busy: boolean;
  paged: boolean;
  compactAndroid?: boolean;
  save: (edit: ScoreHeaderEdit) => Promise<Score | undefined>;
  saveText: (field: "title" | "artist", value: string) => Promise<Score | undefined>;
  openHarmony: () => void;
  openTranspose: () => void;
  transposeSemitone: (amount: number) => void;
}) {
  const storedBpm = score.Bpm ? String(score.Bpm) : "";
  const [bpm, setBpm] = useState(storedBpm);
  const [notice, setNotice] = useState("");
  const cancel = useRef(false);
  const capo = Math.min(12, Number(String(score.Capo ?? "").match(/\d+/)?.[0] ?? 0));
  useEffect(() => setBpm(storedBpm), [storedBpm]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function commitBpm() {
    if (cancel.current) { cancel.current = false; return; }
    if (busy) { setBpm(storedBpm); return; }
    const text = bpm.trim();
    if (text && !/^[+-]?\d+$/.test(text)) {
      setBpm(storedBpm);
      setNotice("BPM 请输入 30–240 的整数，已恢复原值。");
      return;
    }
    const raw = text ? Number(text) : 0;
    const value = text ? Math.max(30, Math.min(240, raw)) : 0;
    if (text && raw !== value) setNotice(`BPM 已自动限制到 ${value}（允许范围 30–240）。`);
    const normalized = value ? String(value) : "";
    setBpm(normalized);
    if (normalized !== storedBpm && !await save({ kind: "bpm", value })) setBpm(storedBpm);
  }

  return <header className={`score-header ${paged ? "score-header-paged" : ""}`} aria-label="曲谱页头" data-android-summary={compactAndroid || undefined}>
    {!paged && <h1><HeaderText label="曲名" value={score.Title} busy={busy} required onInvalid={setNotice} save={(value) => saveText("title", value)} /></h1>}
    {notice && <p role="status" className="mt-1 text-center text-xs font-medium text-[var(--warning)]">{notice}</p>}
    <AndroidDisclosure compact={compactAndroid} label="曲谱信息"
      hint={[score.SelectedKey || score.OriginalKey ? (score.SelectedKey || score.OriginalKey) + " 调" : "", storedBpm && storedBpm + " BPM", capo > 0 && "夹 " + capo + " 品"].filter(Boolean).join(" · ")}>
    <div className="score-header-fields">
      <div className="score-header-field score-header-artist">
        <span>原唱</span><HeaderText label="原唱" value={score.Artist ?? ""} busy={busy} save={(value) => saveText("artist", value)} />
      </div>
      <KeyControl label="原调" value={score.OriginalKey ?? ""} empty="未设" busy={busy}
        onChange={(value) => void save({ kind: "originalKey", value })} />
      <KeyControl label="选调" value={score.SelectedKey ?? ""} empty={score.OriginalKey || "未设"} busy={busy}
        onChange={(value) => void save({ kind: "selectedKey", value })} />
      {score.Lines.some((line) => line.Chords.length) && <div className="score-header-transpose inline-flex items-center gap-0.5 rounded-full border border-border bg-secondary px-1 py-0.5">
        <Button type="button" size="xs" variant="ghost" className="h-6 w-6 rounded-full p-0 text-muted-foreground hover:bg-accent hover:text-foreground" title="全谱和弦降半音" aria-label="降半音"
          disabled={busy} onClick={() => transposeSemitone(-1)}>♭</Button>
        <Button type="button" size="xs" variant="ghost" className="h-6 w-6 rounded-full p-0 text-muted-foreground hover:bg-accent hover:text-foreground" title="全谱和弦升半音" aria-label="升半音"
          disabled={busy} onClick={() => transposeSemitone(1)}>♯</Button>
        <Button type="button" size="xs" variant="ghost" className="h-6 rounded-full px-2 text-xs font-medium text-foreground hover:bg-accent" disabled={busy} onClick={openTranspose}>移调</Button>
      </div>}
      <Button type="button" className="score-header-harmony" size="xs" variant="outline" disabled={busy}
        onClick={openHarmony}><Sparkles className="size-3.5" aria-hidden="true" />选调 / 和声</Button>
      <div className="score-header-field">
        <span>变调夹</span>
        <Select value={String(capo)} disabled={busy} onValueChange={(next) => void save({ kind: "capo", fret: Number(next) })}>
          <SelectTrigger size="sm" aria-label="变调夹" className="score-header-select">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" sideOffset={6} collisionPadding={10} className="studio-control-menu max-h-72">
            <SelectItem value="0">不夹</SelectItem>
            {Array.from({ length: 12 }, (_, i) => <SelectItem value={String(i + 1)} key={i}>{i + 1} 品</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <label className="score-header-field">
        <span>BPM</span>
        <input aria-label="BPM" inputMode="numeric" placeholder="未设" value={bpm} readOnly={busy}
          title="30–240，清空取消设置。Enter 保存，Esc 取消"
          onChange={(event) => setBpm(event.target.value)}
          onBlur={() => void commitBpm()}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
            event.preventDefault();
            if (event.key === "Escape") { cancel.current = true; setBpm(storedBpm); }
            event.currentTarget.blur();
          }} />
      </label>
    </div>
    </AndroidDisclosure>
  </header>;
}
