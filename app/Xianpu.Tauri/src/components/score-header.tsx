import type { ScoreHeaderEdit } from "@/api/score-types";
export type { ScoreHeaderEdit } from "@/api/score-types";
import { AndroidDisclosure } from "@/platform/android-disclosure";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Score } from "@/score";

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
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open || !dialog) return;
    const cancel = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
      if (dialog.open) triggerRef.current?.focus({ preventScroll: true });
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !(event.target instanceof Node)
        || !dialog.contains(event.target)) return;
      cancel(event);
    };
    dialog.addEventListener("cancel", cancel, true);
    dialog.ownerDocument.addEventListener("keydown", keydown, true);
    return () => {
      dialog.removeEventListener("cancel", cancel, true);
      dialog.ownerDocument.removeEventListener("keydown", keydown, true);
    };
  }, [dialog, open]);
  const isLegacyValue = value && !notes.includes(value) && !notes.some((note) => value === `${note}m`);
  const select = (
    <Select value={value || EMPTY_VALUE} disabled={busy} open={open} onOpenChange={setOpen} onValueChange={(next) => onChange(next === EMPTY_VALUE ? "" : next)}>
      <SelectTrigger ref={(node) => { triggerRef.current = node; if (node) setDialog(node.closest("dialog")); }}
        size={variant === "form" ? "default" : "sm"} aria-label={label}
        className={variant === "form" ? "studio-select-control h-9 w-full justify-between" : "score-header-select"}>
        <SelectValue placeholder={empty} />
      </SelectTrigger>
      <SelectContent portalContainer={dialog} position="popper" sideOffset={6} collisionPadding={10} className="studio-control-menu max-h-72"
        onCloseAutoFocus={(event) => {
          if (!dialog?.open) return;
          event.preventDefault();
          triggerRef.current?.focus({ preventScroll: true });
        }}>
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

function HeaderText({ label, value, busy, required, autoSize = false, onInvalid, save }: {
  label: string;
  value: string;
  busy: boolean;
  required?: boolean;
  autoSize?: boolean;
  onInvalid?: (notice: string) => void;
  save: (value: string) => Promise<Score | undefined>;
}) {
  const [draft, setDraft] = useState(value);
  const canceled = useRef(false);
  useEffect(() => setDraft(value), [value]);
  const measuredEm = autoSize
    ? Math.max(3.5, Math.min(20, [...(draft || label)].reduce((sum, ch) => sum + ((ch.codePointAt(0) ?? 0) > 0x024f ? 1.05 : 0.62), 0) + 1.2))
    : undefined;
  return <input aria-label={label} placeholder={label} title="Enter 保存，Esc 取消"
    style={measuredEm !== undefined ? { width: `${measuredEm.toFixed(1)}em` } : undefined}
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

export function ScoreHeader({
  score,
  busy,
  paged,
  compactAndroid = false,
  categories,
  save,
  saveText,
  openHarmony,
  openTranspose,
  transposeSemitone,
  transposeByKey,
}: {
  score: Score;
  busy: boolean;
  paged: boolean;
  compactAndroid?: boolean;
  categories?: string[];
  save: (edit: ScoreHeaderEdit) => Promise<Score | undefined>;
  saveText: (field: "title" | "artist" | "category", value: string) => Promise<Score | undefined>;
  openHarmony: () => void;
  openTranspose: () => void;
  transposeSemitone: (amount: number) => void;
  transposeByKey?: (fromKey: string, toKey: string) => Promise<unknown>;
}) {
  const storedBpm = score.Bpm ? String(score.Bpm) : "";
  const [bpm, setBpm] = useState(storedBpm);
  const [notice, setNotice] = useState("");
  const [metaOpen, setMetaOpen] = useState(false);
  const [transposePopoverOpen, setTransposePopoverOpen] = useState(false);
  const currentKeyLabel = score.SelectedKey?.trim() || score.OriginalKey?.trim() || "C";
  const [fromKey, setFromKey] = useState(currentKeyLabel);
  const [toKey, setToKey] = useState("");
  useEffect(() => {
    setFromKey(currentKeyLabel);
    setToKey("");
  }, [currentKeyLabel, transposePopoverOpen]);
  const cancel = useRef(false);
  const capo = Math.min(12, Number(String(score.Capo ?? "").match(/\d+/)?.[0] ?? 0));
  const categoryOptions = categories?.filter((item) => item && item !== "未分类") ?? [];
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

  if (compactAndroid) {
    return <header className={`score-header ${paged ? "score-header-paged" : ""}`} aria-label="曲谱页头" data-android-summary="true">
      {!paged && <h1><HeaderText label="曲名" value={score.Title} busy={busy} required onInvalid={setNotice} save={(value) => saveText("title", value)} /></h1>}
      {notice && <p role="status" className="mt-1 text-center text-xs font-medium text-[var(--warning)]">{notice}</p>}
      <AndroidDisclosure compact label="曲谱信息"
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

  const summaryParts = [
    score.Artist?.trim() || "未填原唱",
    score.Category?.trim() || "",
    score.OriginalKey?.trim() ? `原调 ${score.OriginalKey.trim()}` : "",
    score.SelectedKey?.trim()
      ? `选调 ${score.SelectedKey.trim()}`
      : (!score.OriginalKey?.trim() ? "调号未设" : ""),
    capo > 0 ? `夹 ${capo} 品` : "",
    storedBpm ? `${storedBpm} BPM` : "BPM 未设",
  ].filter(Boolean);

  return <header className={`score-header score-header-compact ${paged ? "score-header-paged" : ""}`} aria-label="曲谱页头">
    <div className="score-header-bar">
      <div className="score-header-identity">
        {!paged && (
          <h1><HeaderText label="曲名" value={score.Title} busy={busy} required autoSize onInvalid={setNotice} save={(value) => saveText("title", value)} /></h1>
        )}
        <Popover open={metaOpen} onOpenChange={setMetaOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={busy}
              aria-expanded={metaOpen}
              aria-label="编辑原唱、调号、变调夹与 BPM"
              title="点击编辑原唱、原调、选调、变调夹与曲谱 BPM"
              className="score-header-summary-trigger"
            >
              <span className="truncate">{summaryParts.join(" · ")}</span>
              <ChevronDown className={`size-3.5 shrink-0 opacity-70 transition-transform ${metaOpen ? "rotate-180" : ""}`} aria-hidden="true" />
            </button>
          </PopoverTrigger>
          <PopoverContent side="bottom" align="start" sideOffset={6} collisionPadding={12}
            className="grid w-[min(340px,calc(100vw-24px))] gap-3 rounded-xl border-border bg-popover p-3.5 text-popover-foreground shadow-xl">
            <strong className="text-xs font-semibold text-foreground">曲谱信息（原唱 / 分类 / 调号 / 速度）</strong>
            <div className="grid gap-2.5">
              <div className="grid grid-cols-2 gap-2.5">
                <label className="grid gap-1 text-xs font-medium text-foreground">
                  <span>原唱</span>
                  <div className="score-header-field score-header-popover-input">
                    <HeaderText label="原唱" value={score.Artist ?? ""} busy={busy} save={(value) => saveText("artist", value)} />
                  </div>
                </label>
                <label className="grid gap-1 text-xs font-medium text-foreground">
                  <span>分类</span>
                  <div className="score-header-field score-header-popover-input">
                    <HeaderText label="分类" value={score.Category ?? ""} busy={busy} save={(value) => saveText("category", value)} />
                  </div>
                </label>
              </div>
              {categoryOptions.length > 0 && (
                <div className="flex flex-wrap gap-1" role="group" aria-label="快速选择分类">
                  {["未分类", ...categoryOptions].map((item) => {
                    const value = item === "未分类" ? "" : item;
                    const active = (score.Category?.trim() ?? "") === value;
                    return (
                      <Button
                        key={item}
                        type="button"
                        size="xs"
                        variant={active ? "default" : "outline"}
                        aria-pressed={active}
                        disabled={busy}
                        onClick={() => void saveText("category", value)}
                      >
                        {item}
                      </Button>
                    );
                  })}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2.5">
                <KeyControl label="原调" value={score.OriginalKey ?? ""} empty="未设" busy={busy} variant="form"
                  onChange={(value) => void save({ kind: "originalKey", value })} />
                <KeyControl label="选调" value={score.SelectedKey ?? ""} empty={score.OriginalKey || "未设"} busy={busy} variant="form"
                  onChange={(value) => void save({ kind: "selectedKey", value })} />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="grid gap-1.5 text-xs font-medium text-foreground">
                  <span>变调夹</span>
                  <Select value={String(capo)} disabled={busy} onValueChange={(next) => void save({ kind: "capo", fret: Number(next) })}>
                    <SelectTrigger size="default" aria-label="变调夹" className="studio-select-control h-9 w-full justify-between">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" sideOffset={6} collisionPadding={10} className="studio-control-menu max-h-72">
                      <SelectItem value="0">不夹</SelectItem>
                      {Array.from({ length: 12 }, (_, i) => <SelectItem value={String(i + 1)} key={i}>{i + 1} 品</SelectItem>)}
                    </SelectContent>
                  </Select>
                </label>
                <label className="grid gap-1.5 text-xs font-medium text-foreground">
                  <span>曲谱 BPM</span>
                  <div className="score-header-field score-header-popover-input">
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
                  </div>
                </label>
              </div>
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <div className="score-header-fields">
        {score.Lines.some((line) => line.Chords.length) && <div className="score-header-transpose inline-flex items-center gap-0.5 rounded-lg border border-border bg-secondary px-1 py-0.5">
          <Button type="button" size="xs" variant="ghost" className="h-6 w-6 rounded-md p-0 text-muted-foreground hover:bg-accent hover:text-foreground" title="全谱和弦降半音" aria-label="降半音"
            disabled={busy} onClick={() => transposeSemitone(-1)}>♭</Button>
          <Button type="button" size="xs" variant="ghost" className="h-6 w-6 rounded-md p-0 text-muted-foreground hover:bg-accent hover:text-foreground" title="全谱和弦升半音" aria-label="升半音"
            disabled={busy} onClick={() => transposeSemitone(1)}>♯</Button>
          {transposeByKey ? (
            <Popover open={transposePopoverOpen} onOpenChange={setTransposePopoverOpen}>
              <PopoverTrigger asChild>
                <Button type="button" size="xs" variant={transposePopoverOpen ? "secondary" : "ghost"}
                  className="h-6 rounded-md px-1.5 text-xs font-medium text-foreground hover:bg-accent"
                  disabled={busy} aria-expanded={transposePopoverOpen}>移调</Button>
              </PopoverTrigger>
              <PopoverContent side="bottom" align="end" sideOffset={6} collisionPadding={12}
                className="grid w-64 gap-3 rounded-xl border-border bg-popover p-3.5 text-popover-foreground shadow-xl">
                <strong className="text-xs font-semibold text-foreground">按调名批量移调</strong>
                <div className="grid grid-cols-2 gap-2">
                  <KeyControl variant="form" label="当前调" value={fromKey} empty="选择" busy={busy} onChange={setFromKey} />
                  <KeyControl variant="form" label="目标调" value={toKey} empty="选择" busy={busy} onChange={setToKey} />
                </div>
                {Boolean(fromKey && toKey && fromKey === toKey) && (
                  <p className="m-0 text-[11px] text-muted-foreground">当前调与目标调相同，请选择其他调。</p>
                )}
                <div className="flex justify-end gap-1.5">
                  <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => setTransposePopoverOpen(false)}>取消</Button>
                  <Button type="button" size="xs" disabled={busy || !fromKey || !toKey || fromKey === toKey}
                    onClick={async () => {
                      if (await transposeByKey(fromKey, toKey)) setTransposePopoverOpen(false);
                    }}>确定移调</Button>
                </div>
              </PopoverContent>
            </Popover>
          ) : (
            <Button type="button" size="xs" variant="ghost" className="h-6 rounded-md px-1.5 text-xs font-medium text-foreground hover:bg-accent" disabled={busy} onClick={openTranspose}>移调</Button>
          )}
        </div>}
        <Button type="button" className="score-header-harmony" size="xs" variant="outline" disabled={busy}
          onClick={openHarmony}><Sparkles className="size-3.5" aria-hidden="true" />选调 / 和声</Button>
      </div>
    </div>
    {notice && <p role="status" className="mt-1 text-left text-xs font-medium text-[var(--warning)]">{notice}</p>}
  </header>;
}
