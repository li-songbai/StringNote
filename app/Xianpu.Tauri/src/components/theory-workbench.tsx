import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { Guitar, ListPlus, Waves } from "lucide-react";
import { ButtonGroup } from "@/components/ui/button-group";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { degreeLabel, pitchClass, pitchNames } from "@/theory";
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
  return <ToggleGroup type="single" size="sm" variant="outline" aria-label={label} value={value}
    className="flex-wrap" onValueChange={(next) => {
      const match = options.find(([id]) => id === next);
      if (match) onChange(match[0]);
    }}>
    {options.map(([id, caption]) =>
      <ToggleGroupItem key={id} value={id} className="h-7 whitespace-nowrap text-[11px]">{caption}</ToggleGroupItem>)}
  </ToggleGroup>;
}

function VoicingDiagram({ shape }: { shape: Shape }) {
  const fretted = shape.filter((fret): fret is number => fret !== null && fret > 0);
  const low = Math.min(...fretted);
  const start = low > 3 && fretted.length ? low : 1;
  const rows = Math.max(4, Math.max(0, ...fretted) - start + 1);
  const x = (index: number) => 16 + index * 10;
  const y = (fret: number) => 17 + fret * 44 / rows;
  return <svg viewBox="0 0 78 68" width="70" height="62" aria-hidden="true">
    {shape.map((fret, index) => <g key={index}>
      <line x1={x(index)} y1={y(0)} x2={x(index)} y2={y(rows)} stroke="#a1a1aa" />
      {fret === null || fret === 0 ? <text x={x(index)} y="13" textAnchor="middle" fill="#52525b" fontSize="8">{fret === null ? "×" : "○"}</text>
        : <circle cx={x(index)} cy={y(fret - start + .5)} r="3.5" fill="#236b46" />}
    </g>)}
    {Array.from({ length: rows + 1 }, (_, row) => <line key={row} x1={x(0)} y1={y(row)} x2={x(5)} y2={y(row)} stroke="#71717a" strokeWidth={row === 0 && start === 1 ? 2 : 1} />)}
    {start > 1 && <text x="1" y={y(.7)} fill="#52525b" fontSize="7">{start}</text>}
  </svg>;
}

export function ChordAnatomy({ root, degrees, tuning, reverse, onReverse, chord, onChord, picked, onClear, matches,
  shape, shapes, shapeIndex, onShape, loading, play, addToGroove }: {
  root: number; degrees: number[]; tuning: number[]; reverse: boolean; onReverse: (value: boolean) => void;
  chord: string; onChord: (value: string) => void; picked: Shape; onClear: () => void; matches: string[];
  shape?: Shape; shapes: Shape[]; shapeIndex: number; onShape: (value: number) => void; loading: boolean;
  play: (points: AnatomyNote[], mode: AnatomyPlayback) => void;
  addToGroove: (chord: string, shape: Shape) => void;
}) {
  const [diatonic, setDiatonic] = useState(true);
  const [explore, setExplore] = useState(false);
  const [draft, setDraft] = useState("");
  const [match, setMatch] = useState("");
  const [lens, setLens] = useState<"all" | "open" | "movable">("all");
  useEffect(() => { setLens("all"); }, [chord, tuning]);
  const chordHead = chord.match(/^[A-G][#b]?/i)?.[0] ?? chordRoots[root];
  const chordQuality = chord.slice(chordHead.length).split("/")[0];
  const chordRoot = chordRoots.indexOf(chordHead);
  const chosen = reverse ? picked : shape;
  const title = reverse ? (matches.includes(match) ? match : matches[0]) : chord;
  const shownRoot = reverse ? chordRoots.indexOf(title?.match(/^[A-G][#b]?/i)?.[0] ?? "") : chordRoot;
  const gallery = shapes.map((shape, index) => ({ shape, index })).filter(({ shape: row }) =>
    lens === "all" || row.includes(0) === (lens === "open"));
  const galleryIndex = gallery.findIndex(({ index }) => index === shapeIndex);
  const points = chosen?.flatMap((fret, string) => fret === null ? [] : [{ fret, string }]) ?? [];
  const submit = () => { const name = draft.trim().replaceAll("♯", "#").replaceAll("♭", "b"); if (name) onChord(name[0].toUpperCase() + name.slice(1)); };
  return <div className="studio-anatomy-layout" aria-label="和弦解剖">
    <div className="studio-anatomy-controls">
      <StudioPills<"reverse" | "forward"> value={reverse ? "reverse" : "forward"} onChange={(mode) => onReverse(mode === "reverse")} label="和弦解剖模式"
        options={[["forward", "查和弦指法"], ["reverse", "点弦识和弦"]]} />
      {reverse ? <>
        <p className="rounded-lg border border-green-200 bg-green-50 p-2 text-xs text-green-900">在上方指板点选每根弦的品位；再次点击同一品切为哑音 ×，点击 0 品选空弦。</p>
        <div className={chips}>{[...picked].map((fret, i) => <span className="rounded-md border px-2 py-1 text-xs" key={i}>{6-i}弦 {fret ?? "×"}</span>)}</div>
        <Button type="button" size="sm" variant="outline" onClick={onClear}>清除选弦</Button>
        <div role="status" className="text-xs text-zinc-500">识别候选</div>
        {matches.length ? <div className={chips}>{matches.map((m) =>
          <Button key={m} type="button" size="sm" variant={title === m ? "secondary" : "outline"} onClick={() => setMatch(m)}>{m}</Button>)}</div>
          : <p className="text-xs text-zinc-500">选中多个音后查看候选和弦。</p>}
      </> : <>
        <div className={chips}>
          <StudioPills<"key" | "free"> value={diatonic ? "key" : "free"} onChange={(mode) => setDiatonic(mode === "key")} label="根音范围"
            options={[["key", "调内 1–7级"], ["free", "自由 12音"]]} />
          <StudioPills<"expand" | "basic"> value={explore ? "expand" : "basic"} onChange={(mode) => setExplore(mode === "expand")} label="和弦色彩"
            options={[["basic", "常用和弦"], ["expand", "全色彩探索"]]} />
        </div>
        <span className="text-xs font-semibold text-zinc-500">根音</span>
        <div className={chips}>{(diatonic ? degrees.map((n) => pitchClass(root + n)) : chordRoots.map((_, n) => n)).map((n) =>
          <Button key={n} type="button" size="sm" variant={n === chordRoot ? "secondary" : "outline"} onClick={() => onChord(chordRoots[n] + chordQuality)}>{pitchNames[n]}</Button>)}</div>
        <span className="text-xs font-semibold text-zinc-500">性质与色彩</span>
        <div className={chips}>{(explore ? [...qualities, ...colorQualities] : qualities).map(([id, label]) =>
          <Button key={id} type="button" size="sm" variant={id === chordQuality ? "secondary" : "outline"} onClick={() => onChord(chordHead + id)}>{label}</Button>)}</div>
        <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <Input aria-label="自由输入和弦" value={draft} maxLength={24} placeholder="如 Cmaj7 或 G/B" onChange={(event) => setDraft(event.target.value)} />
          <Button type="submit" size="sm" disabled={!draft.trim()}>解剖</Button>
        </form>
      </>}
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
      {!chosen ? <p role="status" className="text-xs text-zinc-500">{loading ? "正在计算当前调弦的指法…" : "当前调弦没有可用指法。可换调弦，或尝试另一种和弦写法。"}</p> : <>
        <div className="studio-anatomy-current-voicing"><VoicingDiagram shape={chosen} />
        <div className="studio-anatomy-strings" aria-label="六弦组成音">
          {chosen.map((fret, index) => <button key={index} type="button" disabled={fret === null}
            className="grid cursor-pointer gap-1 rounded-lg border bg-zinc-50 py-2 text-xs hover:bg-green-50 disabled:cursor-default disabled:text-zinc-400"
            aria-label={fret === null ? `第 ${6 - index} 弦哑音` : `试听第 ${6 - index} 弦 ${fret} 品`}
            onClick={() => fret !== null && play([{ string: index, fret }], "single")}>
            <span className="text-zinc-500">{6-index}弦</span><strong>{fret === null ? "×" : pitchNames[pitchClass(tuning[index] + fret)]}</strong>
            <span>{fret === null ? "哑音" : fret === 0 ? "空弦" : fret + " 品"}</span>
            {fret !== null && shownRoot >= 0 && <span className="text-green-700">{degreeLabel(tuning[index] + fret, shownRoot)}</span>}
          </button>)}
        </div></div>
      </>}
      {!reverse && !!shapes.length && <>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <h4 className="text-sm font-semibold">全指板可用指法 · {gallery.length} 个</h4>
          <StudioPills<"all" | "open" | "movable"> label="指法范围" value={lens} onChange={(next) => {
            setLens(next);
            const first = shapes.findIndex((row) => next === "all" || row.includes(0) === (next === "open"));
            if (first >= 0) onShape(first);
          }} options={[[ "all", "全部"], ["open", "开放指法"], ["movable", "可移动指法"]]} />
          <div className={chips}>
            <Button type="button" size="sm" variant="outline" aria-label="上一个指法" disabled={galleryIndex <= 0} onClick={() => { if (galleryIndex > 0) onShape(gallery[galleryIndex - 1].index); }}>‹</Button>
            <span className="text-xs tabular-nums text-zinc-500">{galleryIndex >= 0 ? `${galleryIndex + 1} / ${gallery.length}` : `${gallery.length} 个`}</span>
            <Button type="button" size="sm" variant="outline" aria-label="下一个指法" disabled={galleryIndex + 1 >= gallery.length} onClick={() => { if (gallery[galleryIndex + 1]) onShape(gallery[galleryIndex + 1].index); }}>›</Button>
          </div>
        </div>
        <div className={chips}>{gallery.map(({ shape: item, index }) =>
          <button key={index} type="button" aria-label={`选择把位 ${index + 1}`} aria-pressed={index === shapeIndex}
            className={"cursor-pointer rounded-lg border p-1 text-[10px] " + (index === shapeIndex ? "border-green-200 bg-green-50" : "hover:bg-zinc-50")}
            onClick={() => { onShape(index); play(item.flatMap((fret, string) => fret === null ? [] : [{ fret, string }]), "strum"); }}>
            <VoicingDiagram shape={item} />{item.map((fret) => fret ?? "×").join(" · ")}
          </button>)}</div>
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
  return <fieldset disabled={locked} className="grid min-w-0 items-start gap-4 lg:grid-cols-[290px_minmax(0,1fr)]" aria-label="我的乐理收集本">
    <div className="grid gap-2">
      <Button type="button" onClick={() => { setFilter("全部"); onAdd(); }}>＋ 拍下当前指板存入收集本</Button>
      <label className="picker text-center">
        {importing ? "正在读取旧版备份…" : "导入旧版收集本"}
        <input type="file" accept=".db,.sqlite,.sqlite3,.json" disabled={importing} aria-label="导入旧版收集本" onChange={(event) => {
          const file = event.currentTarget.files?.item(0);
          event.currentTarget.value = "";
          if (file) { setFilter("全部"); onImport(file); }
        }} />
      </label>
      <div className={chips}>{["全部", ...allTags.filter((tag) => tag !== "全部")].map((tag) =>
        <Button key={tag} type="button" size="sm" variant={tag === filter ? "secondary" : "outline"} onClick={() => setFilter(tag)}>{tag}</Button>)}</div>
      <div className="grid max-h-80 gap-1 overflow-y-auto rounded-lg bg-zinc-50 p-2">
        {visible.length ? visible.map((note) => <button key={note.id} type="button" aria-pressed={note.id === active?.id}
          className={"grid cursor-pointer gap-1 rounded-md border p-2 text-left " + (note.id === active?.id ? "border-green-200 bg-green-50" : "border-transparent hover:bg-white")}
          onClick={() => { setConfirmId(""); onSelect(note.id); }}>
          <strong className="text-sm">{note.title || "未命名乐理卡片"}</strong><span className="text-xs text-zinc-500">{note.tag} · {note.summary}</span>
        </button>) : <p className="px-2 py-4 text-xs text-zinc-500">{notes.length ? "此分类还没有卡片。" : "还没有收藏乐理卡片。"}</p>}
      </div>
    </div>
    <Card className={part}>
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
        <div className={chips}><span className="text-xs text-zinc-500">快速插入：</span>{[active.summary, "根音位置：", "练习心得："].map((snippet) =>
          <Button key={snippet} type="button" size="sm" variant="outline" onClick={() => onChange({ body: (active.body ? active.body + "\n" : "") + snippet })}>{snippet}</Button>)}</div>
        <textarea className="min-h-32 w-full resize-y rounded-md border p-2 text-sm" aria-label="乐理笔记" value={active.body} onChange={(event) => onChange({ body: event.target.value })} />
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className={chips}>
            <span className="text-xs text-zinc-500" role="status">{saveState === "saving" ? "保存中…" : saveState === "failed" ? "尚未保存" : "已保存在曲库"}</span>
            {saveState === "failed" && <Button type="button" size="sm" variant="outline" onClick={onRetrySave}>重试保存</Button>}
          </div>
          {confirmId === active.id ? <div className={chips}><Button type="button" size="sm" variant="outline" onClick={() => setConfirmId("")}>取消</Button>
            <Button type="button" size="sm" variant="destructive" onClick={() => { onRemove(active.id); setConfirmId(""); }}>确认删除</Button></div>
            : <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmId(active.id)}>删除卡片</Button>}
        </div>
      </> : <p className="text-sm text-zinc-500">选中任意乐理卡片即可编辑笔记，或一键还原其指板快照。</p>}
    </Card>
  </fieldset>;
}
