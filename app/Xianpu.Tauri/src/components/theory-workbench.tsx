import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { Guitar, ListPlus, Waves } from "lucide-react";
import { ButtonGroup } from "@/components/ui/button-group";
import { FilePickerButton } from "@/components/ui/file-picker-button";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { AndroidDisclosure } from "@/platform/android-disclosure";
import { degreeLabel, pitchClass, pitchNames } from "@/theory";
import { detectBarres } from "@/chord-diagram";
import { computeCloseVoiceTriads, computeShellVoicings, type VoicingLensKind } from "@/theory-coaches";
import type { TheoryNote } from "@/theory-notebook";

type Shape = (number | null)[];
export type AnatomyNote = { string: number; fret: number };
export type AnatomyPlayback = "strum" | "arpeggio" | "single";
const chordRoots = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const qualities = [["", "大三"], ["m", "小三"], ["7", "属七"], ["maj7", "大七"], ["m7", "小七"], ["sus4", "挂四"], ["add9", "加九"]];
const colorQualities = [["sus2", "挂二"], ["dim", "减三"], ["aug", "增三"], ["m7b5", "半减七"], ["dim7", "减七"], ["9", "九和弦"], ["11", "十一和弦"], ["13", "十三和弦"]];
const part = "grid content-start gap-3 p-4";
const chips = "flex flex-wrap items-center gap-1.5";

export function StudioPills<T extends string>({ options, value, onChange, label }: {
  options: readonly (readonly [T, ReactNode])[]; value: T; onChange: (value: T) => void; label: string;
}) {
  return <ToggleGroup type="single" size="sm" variant="outline" spacing={1} aria-label={label} value={value}
    className="studio-pills flex-wrap" onValueChange={(next) => {
      const match = options.find(([id]) => id === next);
      if (match) onChange(match[0]);
    }}>
    {options.map(([id, caption]) =>
      <ToggleGroupItem key={id} value={id} className="h-7 whitespace-nowrap text-[11px]">{caption}</ToggleGroupItem>)}
  </ToggleGroup>;
}

function VoicingDiagram({ shape }: { shape: Shape }) {
  const fretted = shape.filter((fret): fret is number => fret !== null && fret > 0);
  const high = Math.max(0, ...fretted);
  const low = fretted.length ? Math.min(...fretted) : 1;
  const start = high <= 4 ? 1 : low;
  const rows = Math.max(4, high - start + 1);
  const barres = detectBarres({ frets: shape, fingers: [0, 0, 0, 0, 0, 0] });
  const x = (index: number) => 16 + index * 10;
  const y = (fret: number) => 17 + fret * 44 / rows;
  return <svg viewBox="0 0 78 68" width="70" height="62" aria-hidden="true">
    {shape.map((fret, index) => <g key={`s-${index}`}>
      <line x1={x(index)} y1={y(0)} x2={x(index)} y2={y(rows)} stroke="var(--muted)" opacity="0.5" />
      {(fret === null || fret === 0) && <text x={x(index)} y="12.5" textAnchor="middle"
        fill={fret === 0 ? "var(--brand-ink, var(--brand))" : "var(--muted)"} fontSize="8">{fret === null ? "×" : "○"}</text>}
    </g>)}
    {Array.from({ length: rows + 1 }, (_, row) => <line key={row} x1={x(0)} y1={y(row)} x2={x(5)} y2={y(row)} stroke="var(--muted)" strokeWidth={row === 0 && start === 1 ? 2.2 : 1} />)}
    {barres.map((barre) => {
      const cy = y(barre.fret - start + .5);
      return <rect key={`b-${barre.fret}-${barre.from}`} x={x(barre.from) - 3.1} y={cy - 3.1}
        width={x(barre.to) - x(barre.from) + 6.2} height="6.2" rx="3.1" fill="var(--brand)" />;
    })}
    {shape.map((fret, index) => {
      if (!fret || barres.some((barre) => barre.fret === fret && index >= barre.from && index <= barre.to)) return null;
      return <circle key={`d-${index}`} cx={x(index)} cy={y(fret - start + .5)} r="3.5" fill="var(--brand)" />;
    })}
    {start > 1 && <text x="11" y={y(.68)} textAnchor="end" fill="var(--muted)" fontSize="7.5" fontWeight="600">{start}</text>}
  </svg>;
}

export function ChordAnatomy({ root, degrees, tuning, reverse, onReverse, chord, onChord, picked, onClear, matches,
  shape, shapes, shapeIndex, onShape, onCustomVoicing, loading, play, addToGroove, compactMobile = false }: {
  root: number; degrees: number[]; tuning: number[]; reverse: boolean; onReverse: (value: boolean) => void;
  chord: string; onChord: (value: string) => void; picked: Shape; onClear: () => void; matches: string[];
  shape?: Shape; shapes: Shape[]; shapeIndex: number; onShape: (value: number) => void;
  onCustomVoicing?: (shape: Shape | null) => void; loading: boolean;
  play: (points: AnatomyNote[], mode: AnatomyPlayback) => void;
  addToGroove: (chord: string, shape: Shape) => void;
  compactMobile?: boolean;
}) {
  const [diatonic, setDiatonic] = useState(true);
  const [explore, setExplore] = useState(false);
  const [draft, setDraft] = useState("");
  const [match, setMatch] = useState("");
  const [lens, setLens] = useState<VoicingLensKind>("all");
  const [lensIdx, setLensIdx] = useState(0);
  useEffect(() => { setLens("all"); setLensIdx(0); onCustomVoicing?.(null); }, [chord, tuning, onCustomVoicing]);
  const isSpecialLens = lens === "triads123" || lens === "triads234" || lens === "triads345" || lens === "shells";
  const lensVoicings = useMemo(() => {
    if (!isSpecialLens) return [];
    if (lens === "shells") return computeShellVoicings(chord, tuning, 0);
    return computeCloseVoiceTriads(chord, tuning, 0, lens === "triads123" ? "123" : lens === "triads234" ? "234" : "345");
  }, [isSpecialLens, lens, chord, tuning]);
  const activeLensVoicing = isSpecialLens ? lensVoicings[lensIdx] ?? lensVoicings[0] : undefined;
  const chordHead = chord.match(/^[A-G][#b]?/i)?.[0] ?? chordRoots[root];
  const chordQuality = chord.slice(chordHead.length).split("/")[0];
  const chordRoot = chordRoots.indexOf(chordHead);
  const chosen = reverse ? picked : (isSpecialLens ? activeLensVoicing?.frets : shape);
  const title = reverse ? (matches.includes(match) ? match : matches[0]) : chord;
  const shownRoot = reverse ? chordRoots.indexOf(title?.match(/^[A-G][#b]?/i)?.[0] ?? "") : chordRoot;
  const gallery = shapes.map((row, index) => ({ shape: row, index })).filter(({ shape: row }) =>
    lens === "all" || (lens === "open" ? row.includes(0) : lens === "movable" ? !row.includes(0) : true));
  const galleryIndex = gallery.findIndex(({ index }) => index === shapeIndex);
  const points = chosen?.flatMap((fret, string) => fret === null ? [] : [{ fret, string }]) ?? [];
  const submit = () => { const name = draft.trim().replaceAll("♯", "#").replaceAll("♭", "b"); if (name) onChord(name[0].toUpperCase() + name.slice(1)); };
  return <div className="studio-anatomy-layout" aria-label="和弦解剖">
    <div className="studio-anatomy-controls">
      <StudioPills<"reverse" | "forward"> value={reverse ? "reverse" : "forward"} onChange={(mode) => onReverse(mode === "reverse")} label="和弦解剖模式"
        options={[["forward", "查和弦指法"], ["reverse", "点弦识和弦"]]} />
      {reverse ? <>
        <p className="rounded-lg border border-[var(--tint-border)] bg-accent p-2 text-xs text-accent-foreground">在上方指板点选每根弦的品位；再次点击同一品切为哑音 ×，点击 0 品选空弦。</p>
        <div className={chips}>{[...picked].map((fret, i) => <span className="rounded-md border px-2 py-1 text-xs" key={i}>{6-i}弦 {fret ?? "×"}</span>)}</div>
        <Button type="button" size="sm" variant="outline" onClick={onClear}>清除选弦</Button>
        <div role="status" className="text-xs text-muted-foreground">识别候选</div>
        {matches.length ? <div className={chips}>{matches.map((m) =>
          <Button key={m} type="button" size="sm" variant={title === m ? "secondary" : "outline"} onClick={() => setMatch(m)}>{m}</Button>)}</div>
          : <p className="text-xs text-muted-foreground">选中多个音后查看候选和弦。</p>}
      </> : <AndroidDisclosure compact={compactMobile} label="切换和弦" hint={chord}>
        <div className="grid gap-2.5">
        <div className={chips}>
          <StudioPills<"key" | "free"> value={diatonic ? "key" : "free"} onChange={(mode) => setDiatonic(mode === "key")} label="根音范围"
            options={[["key", "调内 1–7级"], ["free", "自由 12音"]]} />
          <StudioPills<"expand" | "basic"> value={explore ? "expand" : "basic"} onChange={(mode) => setExplore(mode === "expand")} label="和弦色彩"
            options={[["basic", "常用和弦"], ["expand", "全色彩探索"]]} />
        </div>
        <span className="text-xs font-semibold text-muted-foreground">根音</span>
        <div className={chips}>{(diatonic ? degrees.map((n) => pitchClass(root + n)) : chordRoots.map((_, n) => n)).map((n) =>
          <Button key={n} type="button" size="sm" variant={n === chordRoot ? "secondary" : "outline"} onClick={() => onChord(chordRoots[n] + chordQuality)}>{pitchNames[n]}</Button>)}</div>
        <span className="text-xs font-semibold text-muted-foreground">性质与色彩</span>
        <div className={chips}>{(explore ? [...qualities, ...colorQualities] : qualities).map(([id, label]) =>
          <Button key={id} type="button" size="sm" variant={id === chordQuality ? "secondary" : "outline"} onClick={() => onChord(chordHead + id)}>{label}</Button>)}</div>
        <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <Input aria-label="自由输入和弦" value={draft} maxLength={24} placeholder="如 Cmaj7 或 G/B" onChange={(event) => setDraft(event.target.value)} />
          <Button type="submit" size="sm" disabled={!draft.trim()}>解剖</Button>
        </form>
        </div>
      </AndroidDisclosure>}
    </div>
    <Card className={`${part} studio-anatomy-report`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-bold">{title || "和弦解剖"}</h3>
        <div className="flex flex-wrap gap-2">
          <ButtonGroup aria-label="和弦试听">
            <Button type="button" size="sm" disabled={!points.length} onClick={() => play(points, "strum")}><Guitar aria-hidden="true" />扫弦试听</Button>
            <Button type="button" size="sm" variant="outline" disabled={!points.length} onClick={() => play(points, "arpeggio")}><Waves aria-hidden="true" />分解试听</Button>
          </ButtonGroup>
          <Button type="button" size="sm" variant="outline" disabled={!chosen || !title || !points.length || loading}
            onClick={() => { if (chosen && title) addToGroove(title, chosen); }}><ListPlus aria-hidden="true" />加入和弦进行</Button>
        </div>
      </div>
      {!chosen ? <p role="status" className="text-xs text-muted-foreground">{loading ? "正在计算当前调弦的指法…" : "当前调弦没有可用指法。可换调弦，或尝试另一种和弦写法。"}</p> : <>
        <div className="studio-anatomy-current-voicing"><VoicingDiagram shape={chosen} />
        <div className="studio-anatomy-strings" aria-label="六弦组成音">
          {chosen.map((fret, index) => <button key={index} type="button" disabled={fret === null}
            className="grid cursor-pointer gap-1 rounded-lg border border-border bg-secondary py-2 text-xs hover:bg-accent disabled:cursor-default disabled:text-muted-foreground"
            aria-label={fret === null ? `第 ${6 - index} 弦哑音` : `试听第 ${6 - index} 弦 ${fret} 品`}
            onClick={() => fret !== null && play([{ string: index, fret }], "single")}>
            <span className="text-muted-foreground">{6-index}弦</span><strong>{fret === null ? "×" : pitchNames[pitchClass(tuning[index] + fret)]}</strong>
            <span>{fret === null ? "哑音" : fret === 0 ? "空弦" : fret + " 品"}</span>
            {fret !== null && shownRoot >= 0 && <span className="text-[var(--brand-ink)]">{degreeLabel(tuning[index] + fret, shownRoot)}</span>}
          </button>)}
        </div></div>
      </>}
      {!reverse && (!!shapes.length || isSpecialLens) && <>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <h4 className="text-sm font-semibold">
            {isSpecialLens ? `${lens === "shells" ? "爵士 R–3–7 壳和弦" : "三弦组紧排三和弦"} · ${lensVoicings.length} 个` : `全指板可用指法 · ${gallery.length} 个`}
          </h4>
          <StudioPills<VoicingLensKind> label="指法范围" value={lens} onChange={(next) => {
            setLens(next);
            setLensIdx(0);
            if (next === "triads123" || next === "triads234" || next === "triads345" || next === "shells") {
              const computed = next === "shells"
                ? computeShellVoicings(chord, tuning, 0)
                : computeCloseVoiceTriads(chord, tuning, 0, next === "triads123" ? "123" : next === "triads234" ? "234" : "345");
              onCustomVoicing?.(computed[0]?.frets ?? null);
            } else {
              onCustomVoicing?.(null);
              const first = shapes.findIndex((row) => next === "all" || row.includes(0) === (next === "open"));
              if (first >= 0) onShape(first);
            }
          }} options={[
            ["all", "全部"],
            ["open", "开放"],
            ["movable", "可移动"],
            ["triads123", "1-2-3弦三和弦"],
            ["triads234", "2-3-4弦三和弦"],
            ["triads345", "3-4-5弦三和弦"],
            ["shells", "R-3-7壳和弦"],
          ]} />
          {!isSpecialLens && <div className={chips}>
            <Button type="button" size="sm" variant="outline" aria-label="上一个指法" disabled={galleryIndex <= 0} onClick={() => { if (galleryIndex > 0) onShape(gallery[galleryIndex - 1].index); }}>‹</Button>
            <span className="text-xs tabular-nums text-muted-foreground">{galleryIndex >= 0 ? `${galleryIndex + 1} / ${gallery.length}` : `${gallery.length} 个`}</span>
            <Button type="button" size="sm" variant="outline" aria-label="下一个指法" disabled={galleryIndex + 1 >= gallery.length} onClick={() => { if (gallery[galleryIndex + 1]) onShape(gallery[galleryIndex + 1].index); }}>›</Button>
          </div>}
        </div>
        {isSpecialLens ? (
          lensVoicings.length ? (
            <div className="studio-anatomy-gallery">{lensVoicings.map((item, idx) => (
              <button key={item.frets.map((f) => f ?? "x").join(",")} type="button" aria-pressed={idx === lensIdx}
                className={"grid cursor-pointer justify-items-center rounded-lg border p-1.5 text-[10px] " + (idx === lensIdx ? "border-[var(--tint-border)] bg-accent text-accent-foreground" : "border-border hover:bg-secondary")}
                onClick={() => {
                  setLensIdx(idx);
                  onCustomVoicing?.(item.frets);
                  play(item.frets.flatMap((fret, string) => fret === null ? [] : [{ fret, string }]), "strum");
                }}>
                <span className="font-semibold" style={{ color: item.color }}>{item.badge}</span>
                <VoicingDiagram shape={item.frets} />
                <span>{item.positionHint}</span>
              </button>
            ))}</div>
          ) : <p className="text-xs text-muted-foreground">当前和弦暂无此类紧凑指法（如强力和弦无三音）。</p>
        ) : (
          <div className="studio-anatomy-gallery">{gallery.map(({ shape: item, index }) =>
            <button key={index} type="button" aria-label={`选择把位 ${index + 1}`} aria-pressed={index === shapeIndex}
              className={"grid cursor-pointer justify-items-center rounded-lg border p-1.5 text-[10px] " + (index === shapeIndex ? "border-[var(--tint-border)] bg-accent text-accent-foreground" : "border-border hover:bg-secondary")}
              onClick={() => { onShape(index); play(item.flatMap((fret, string) => fret === null ? [] : [{ fret, string }]), "strum"); }}>
              <VoicingDiagram shape={item} /><span className="tabular-nums">{item.map((fret) => fret ?? "×").join(" · ")}</span>
            </button>)}</div>
        )}
      </>}
    </Card>
  </div>;
}

const tags = ["CAGED", "音阶", "和弦", "即兴", "调弦", "笔记"];
export function TheoryNotebook<T>({ notes, active, onSelect, onAdd, onChange, onRestore, onRemove, onReplaceSnapshot, importing, onImport, locked, saveState, onRetrySave }: {
  notes: TheoryNote<T>[]; active?: TheoryNote<T>; onSelect: (id: string) => void; onAdd: () => void;
  onChange: (patch: Partial<Pick<TheoryNote<T>, "title" | "tag" | "body">>) => void;
  onRestore: (snapshot: T) => void; onRemove: (id: string) => void;
  onReplaceSnapshot: () => void; importing: boolean; onImport: (file: File) => void;
  locked: boolean; saveState: "idle" | "saving" | "failed"; onRetrySave: () => void;
}) {
  const [filter, setFilter] = useState("全部");
  const [confirmId, setConfirmId] = useState("");
  const allTags = Array.from(new Set([...tags, ...notes.map((card) => card.tag)]));
  const visible = notes.filter((note) => filter === "全部" || note.tag === filter);
  return <fieldset disabled={locked} className="grid h-full min-h-0 flex-1 min-w-0 items-stretch gap-4 lg:grid-cols-[290px_minmax(0,1fr)]" aria-label="我的乐理收集本">
    <div className="flex min-h-0 flex-col gap-2">
      <Button type="button" onClick={() => { setFilter("全部"); onAdd(); }}>＋ 拍下当前指板存入收集本</Button>
      <FilePickerButton
        variant="outline"
        size="sm"
        className="w-full"
        accept=".db,.sqlite,.sqlite3,.json"
        disabled={importing}
        aria-label="导入旧版收集本"
        onChange={(event) => {
          const file = event.currentTarget.files?.item(0);
          event.currentTarget.value = "";
          if (file) { setFilter("全部"); onImport(file); }
        }}
      >
        <Upload className="size-3.5" aria-hidden="true" />
        {importing ? "正在读取旧版备份…" : "导入旧版收集本"}
      </FilePickerButton>
      <div className={chips}>{["全部", ...allTags.filter((tag) => tag !== "全部")].map((tag) =>
        <Button key={tag} type="button" size="sm" variant={tag === filter ? "secondary" : "outline"} onClick={() => setFilter(tag)}>{tag}</Button>)}</div>
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto rounded-lg bg-secondary p-2">
        {visible.length ? visible.map((note) => <button key={note.id} type="button" aria-pressed={note.id === active?.id}
          className={"grid cursor-pointer gap-1 rounded-md border p-2 text-left " + (note.id === active?.id ? "border-[var(--tint-border)] bg-accent text-accent-foreground" : "border-transparent hover:bg-card")}
          onClick={() => { setConfirmId(""); onSelect(note.id); }}>
          <strong className="text-sm">{note.title || "未命名乐理卡片"}</strong><span className="text-xs text-muted-foreground">{note.tag} · {note.summary}</span>
        </button>) : <p className="px-2 py-4 text-xs text-muted-foreground">{notes.length ? "此分类还没有卡片。" : "还没有收藏乐理卡片。"}</p>}
      </div>
    </div>
    <Card className="flex h-full min-h-0 flex-col gap-3 p-4">
      {active ? <>
        <div className="flex items-center gap-2">
          <Input aria-label="卡片标题" value={active.title} onChange={(event) => onChange({ title: event.target.value })} />
          <NativeSelect aria-label="卡片标签" size="sm" value={active.tag} onChange={(event) => onChange({ tag: event.target.value })}>
            {allTags.map((tag) => <option key={tag}>{tag}</option>)}
          </NativeSelect>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2 text-xs">
          <strong>{active.summary}</strong>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => onRestore(active.snapshot)}>还原到上方指板</Button>
            <Button type="button" size="sm" variant="outline" onClick={onReplaceSnapshot}>更新为当前指板</Button>
          </div>
        </div>
        <div className={chips}><span className="text-xs text-muted-foreground">快速插入：</span>{[active.summary, "根音位置：", "练习心得："].map((snippet) =>
          <Button key={snippet} type="button" size="sm" variant="outline" onClick={() => onChange({ body: (active.body ? active.body + "\n" : "") + snippet })}>{snippet}</Button>)}</div>
        <textarea className="min-h-40 w-full flex-1 resize-none rounded-md border border-border bg-background p-2.5 text-sm text-foreground" aria-label="乐理笔记" value={active.body} onChange={(event) => onChange({ body: event.target.value })} />
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className={chips}>
            <span className="text-xs text-muted-foreground" role="status">{saveState === "saving" ? "保存中…" : saveState === "failed" ? "尚未保存" : "已保存在曲库"}</span>
            {saveState === "failed" && <Button type="button" size="sm" variant="outline" onClick={onRetrySave}>重试保存</Button>}
          </div>
          {confirmId === active.id ? <div className={chips}><Button type="button" size="sm" variant="outline" onClick={() => setConfirmId("")}>取消</Button>
            <Button type="button" size="sm" variant="destructive" onClick={() => { onRemove(active.id); setConfirmId(""); }}>确认删除</Button></div>
            : <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmId(active.id)}>删除卡片</Button>}
        </div>
      </> : <p className="text-sm text-muted-foreground">选中任意乐理卡片即可编辑笔记，或一键还原其指板快照。</p>}
    </Card>
  </fieldset>;
}
