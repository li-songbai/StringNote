import { invoke } from "@tauri-apps/api/core";
import { ChevronDown } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { StudioInspector, useStudioDialogDismiss, type DialogFeedback } from "@/components/studio-dialog";
import { scorePartStarts, type LyricStructureEdit, type PartSource } from "@/components/score-editor";
import type { Score } from "@/score";
import { isSameScoreRevision, type ScoreRevision } from "@/api/studio-types";

type Panel = "insert" | "order" | "stack" | "merge";
type Action = "batch" | "compact" | "tab" | "transpose";
const panels: { id: Panel; label: string }[] = [
  { id: "insert", label: "插入段落…" },
  { id: "order", label: "调整段落顺序与分段…" },
  { id: "stack", label: "叠行歌词编辑…" },
  { id: "merge", label: "合并两段为叠行歌词…" },
];

type Props = {
  target: ScoreRevision;
  score: Score;
  busy: boolean;
  feedback: DialogFeedback;
  focusLine?: number;
  initialPanel?: "insert" | "stack" | "order";
  onPanelClose?: () => void;
  onDraftChange?: (draft: { dirty: boolean; discard: () => void } | null) => void;
  edit: (edit: LyricStructureEdit, reveal?: number, expected?: ScoreRevision) => Promise<Score | undefined>;
  previewEdits: (edits: LyricStructureEdit[]) => Promise<Score | undefined>;
  action: (action: Action) => void;
};

function lineLabel(score: Score, index: number) {
  const line = score.Lines[index];
  return `${index + 1} · ${line.PartTitle?.trim() ? `[${line.PartTitle}] ` : ""}${line.Text.trim().slice(0, 36) || "空行"}`;
}

function partLabel(score: Score, start: number, position: number) {
  const line = score.Lines[start];
  return line.PartTitle?.trim() || (line.IsReferenceLine ? line.Text : `段落 ${position + 1}`);
}

function InsertPart({ score, busy, focusLine, edit, close }: Props & { close: () => void }) {
  const available = scorePartStarts(score).filter((start) => !score.Lines[start].IsReferenceLine);
  const [index, setIndex] = useState(focusLine === undefined ? score.Lines.length : Math.min(focusLine + 1, score.Lines.length));
  const [kind, setKind] = useState<PartSource["kind"]>("new");
  const [start, setStart] = useState(available[0] ?? 0);
  const [title, setTitle] = useState("");
  const [lyrics, setLyrics] = useState("");
  const [includeChords, setIncludeChords] = useState(true);
  return <form className="flex min-h-0 flex-auto flex-col overflow-hidden" onSubmit={async (event) => {
    event.preventDefault();
    if (busy) return;
    const source: PartSource = kind === "new" ? { kind, title, lyrics }
      : kind === "copy" ? { kind, start, title, includeChords } : { kind, start };
    if (await edit({ kind: "insertPart", index, source }, index)) close();
  }}>
    <div className="studio-dialog-body grid gap-3 p-5">
      <label className="grid gap-1 text-xs font-medium">
        插入位置
        <NativeSelect className="w-full" disabled={busy} value={index} onChange={(event) => setIndex(Number(event.target.value))}>
          <NativeSelectOption value={0}>曲首</NativeSelectOption>
          {score.Lines.map((_, line) => <NativeSelectOption key={line} value={line + 1}>第 {line + 1} 句后 · {lineLabel(score, line)}</NativeSelectOption>)}
        </NativeSelect>
      </label>
      <label className="grid gap-1 text-xs font-medium">
        插入方式
        <NativeSelect className="w-full" disabled={busy} value={kind} onChange={(event) => setKind(event.target.value as PartSource["kind"])}>
          <NativeSelectOption value="new">新建段落</NativeSelectOption>
          <NativeSelectOption value="copy" disabled={!available.length}>复制已有段落</NativeSelectOption>
          <NativeSelectOption value="reference" disabled={!available.length}>插入反复引用</NativeSelectOption>
        </NativeSelect>
      </label>
      {kind !== "new" && <label className="grid gap-1 text-xs font-medium">
        来源段落
        <NativeSelect className="w-full" disabled={busy} value={start} onChange={(event) => setStart(Number(event.target.value))}>
          {available.map((line, position) => <NativeSelectOption key={line} value={line}>{partLabel(score, line, position)} · 第 {line + 1} 句</NativeSelectOption>)}
        </NativeSelect>
      </label>}
      {kind !== "reference" && <label className="grid gap-1 text-xs font-medium">
        段落名称
        <Input disabled={busy} value={title} required={kind === "new"} placeholder={kind === "new" ? "例如 主歌、副歌或桥段" : "留空沿用原段落名称"}
          onChange={(event) => setTitle(event.target.value)} />
      </label>}
      {kind === "new" && <label className="grid gap-1 text-xs font-medium">
        歌词
        <Textarea className="min-h-24" disabled={busy} placeholder="每句一行，可留空" value={lyrics} onChange={(event) => setLyrics(event.target.value)} />
      </label>}
      {kind === "copy" && <label className="flex cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 shrink-0" disabled={busy} checked={includeChords} onChange={(event) => setIncludeChords(event.target.checked)} />同时复制和弦
      </label>}
    </div>
    <div className="studio-dialog-footer">
      <Button type="button" variant="outline" disabled={busy} onClick={close}>取消</Button>
      <Button type="submit" disabled={busy || (kind === "new" && !title.trim())}>插入段落</Button>
    </div>
  </form>;
}

function ArrangeParts({ score, busy, edit, close, focusLine, apply, changed }: Props & {
  close: () => void;
  apply: () => void;
  changed: boolean;
}) {
  const starts = scorePartStarts(score);
  const splitLines = score.Lines.flatMap((line, index) =>
    starts.includes(index) || line.IsReferenceLine ? [] : [index]);
  const [splitAt, setSplitAt] = useState(focusLine ?? -1);
  const [title, setTitle] = useState("");
  const [joinAt, setJoinAt] = useState<number>();
  const [foldAt, setFoldAt] = useState<number>();
  const [rename, setRename] = useState<{ start: number; title: string }>();
  const [checked, setChecked] = useState<{ score: Score; starts: number[] }>();
  const checkedStarts = checked?.score === score ? checked.starts : [];
  const canStack = checkedStarts.length >= 2 && checkedStarts.length <= 4;
  const parts = starts.map((start, position) => score.Lines.slice(start, starts[position + 1]));
  const copySource = starts.find((start, position) =>
    checkedStarts.includes(start) && parts[position].some((line) => line.Chords.length > 0));
  const stacked = parts.map((part) =>
    !part[0].IsReferenceLine && part.some((line) => line.AltLyrics.length > 0));
  const foldSources = parts.map((part, position) => part[0].IsReferenceLine || !part.some((line) => line.Text.trim())
    ? [] : parts.slice(0, position).flatMap((earlier, index) =>
      !earlier[0].IsReferenceLine && earlier.length === part.length &&
      earlier.every((line, offset) => line.Text === part[offset].Text) ? [index] : []));
  const splitIndex = splitLines.includes(splitAt) ? splitAt : splitLines[0];
  const dismiss = useStudioDialogDismiss(close);
  async function move(position: number, delta: number) {
    const left = Math.min(position, position + delta);
    const start = starts[left];
    const reveal = delta < 0 ? start : start + (starts[left + 2] ?? score.Lines.length) - starts[left + 1];
    await edit({ kind: "swapParts", leftStart: start }, reveal);
  }
  function copyPart(start: number, position: number) {
    const end = starts[position + 1] ?? score.Lines.length;
    const title = starts.length === 1 && !score.Lines[start].PartTitle?.trim()
      ? "段落 2" : partLabel(score, start, position);
    void edit({ kind: "insertPart", index: end, source: { kind: "copy", start, title, includeChords: true } }, end);
  }

  async function foldPart(event: React.FormEvent<HTMLFormElement>, start: number) {
    event.preventDefault();
    const source = new FormData(event.currentTarget).get("referenceSource");
    if (!busy && source !== null && await edit({ kind: "foldDuplicatePart", source: Number(source), duplicate: start }, start)) {
      setFoldAt(undefined);
    }
  }

  return <div className="flex min-h-0 flex-auto flex-col overflow-hidden">
    <div className="studio-dialog-body grid gap-3 p-5">
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="outline"
        disabled={busy || score.Lines.length < 4 || score.Lines.length > 600}
        onClick={() => void edit({ kind: "autoSegment" })}>自动识别段落</Button>
      <Button type="button" size="sm" variant="outline" disabled={busy || !stacked.some(Boolean)}
        onClick={() => void edit({ kind: "expandStacked" })}>全部展开叠行</Button>
      <Button type="button" size="sm" variant="outline" disabled={busy || copySource === undefined || checkedStarts.length < 2}
        onClick={() => void edit({ kind: "copyPartChords", starts: checkedStarts })}>复制和弦到勾选段</Button>
      <Button type="button" size="sm" variant="outline" disabled={busy || !canStack}
        onClick={() => void edit({ kind: "stackSelectedParts", starts: checkedStarts }, Math.min(...checkedStarts))}>
        合并勾选段为叠行
      </Button>
    </div>
    {copySource !== undefined && checkedStarts.length > 1 && <p className="m-0 text-sm text-muted-foreground">
      从「{partLabel(score, copySource, starts.indexOf(copySource))}」复制到其余 {checkedStarts.length - 1} 段，替换对应句已有和弦。
    </p>}
    {canStack && <p className="m-0 text-sm text-muted-foreground">
      合并时按谱面顺序将 {checkedStarts.length} 个勾选段归入第一段，保留主段和弦。
    </p>}
    {splitIndex !== undefined && <form className="grid gap-2 rounded-lg border border-border p-3" onSubmit={async (event) => {
      event.preventDefault();
      if (!busy && title.trim() && await edit({ kind: "setPartTitle", index: splitIndex, title }, splitIndex)) setTitle("");
    }}>
      <label className="grid gap-1 text-xs font-medium">从哪一句开始新段落
        <NativeSelect className="w-full" value={splitIndex} disabled={busy} onChange={(event) => setSplitAt(Number(event.target.value))}>
          {splitLines.map((index) => <NativeSelectOption key={index} value={index}>{lineLabel(score, index)}</NativeSelectOption>)}
        </NativeSelect>
      </label>
      <Input aria-label="新段落标题" placeholder="例如 副歌" value={title} disabled={busy}
        onChange={(event) => setTitle(event.target.value)} />
      <Button className="justify-self-start" size="sm" type="submit" disabled={busy || !title.trim()}>在此拆分段落</Button>
    </form>}
    <ol className="m-0 grid list-none gap-2 p-0" aria-label="段落顺序">
    {starts.map((start, position) => <li key={start} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2.5">
      <div>
        <label className="inline-flex cursor-pointer items-center gap-2">
          {!score.Lines[start].IsReferenceLine && <input type="checkbox" className="size-4 shrink-0" disabled={busy}
            aria-label={`勾选 ${partLabel(score, start, position)}`} checked={checkedStarts.includes(start)}
            onChange={(event) => setChecked({ score, starts: event.target.checked
              ? [...checkedStarts, start] : checkedStarts.filter((index) => index !== start) })} />}
          <strong>{partLabel(score, start, position)}</strong>
        </label>
        <span className="ml-2 text-xs text-muted-foreground">{(starts[position + 1] ?? score.Lines.length) - start} 句</span>
        {!score.Lines[start].IsReferenceLine && <p className="m-0 mt-0.5 text-xs text-muted-foreground">{score.Lines[start].Text.trim().slice(0, 60)}</p>}
      </div>
      <div className="flex flex-wrap gap-1">
        {!score.Lines[start].IsReferenceLine && <NativeSelect
          aria-label={`${partLabel(score, start, position)}反复次数`}
          value={Math.min(4, Math.max(1, score.Lines[start].RepeatCount ?? 1))}
          disabled={busy} onChange={(event) => void edit({ kind: "setPartRepeat", index: start, count: Number(event.target.value) })}>
          {[1, 2, 3, 4].map((count) => <NativeSelectOption key={count} value={count}>×{count}</NativeSelectOption>)}
        </NativeSelect>}
        <Button type="button" size="xs" variant="outline" disabled={busy || position === 0}
          aria-label={`上移 ${partLabel(score, start, position)}`} onClick={() => void move(position, -1)}>上移</Button>
        <Button type="button" size="xs" variant="outline" disabled={busy || position === starts.length - 1}
          aria-label={`下移 ${partLabel(score, start, position)}`} onClick={() => void move(position, 1)}>下移</Button>
        {stacked[position] && <Button type="button" size="xs" variant="outline" disabled={busy}
          aria-label={`展开叠行 ${partLabel(score, start, position)}`}
          onClick={() => void edit({ kind: "expandStacked", start }, start)}>展开叠行</Button>}
        {score.Lines[start].IsReferenceLine ? <Button type="button" size="xs" variant="outline" disabled={busy}
          onClick={() => void edit({ kind: "remove", index: start }, Math.max(0, Math.min(start, score.Lines.length - 2)))}>
          移除引用行
        </Button> : <>
          <Button type="button" size="xs" variant="outline" disabled={busy}
            onClick={() => { setJoinAt(undefined); setFoldAt(undefined); setRename({ start, title: partLabel(score, start, position) }); }}>
            改段名…
          </Button>
          <Button type="button" size="xs" variant="outline" disabled={busy}
            onClick={() => copyPart(start, position)}>复制段</Button>
        </>}
        {position > 0 && score.Lines[start].PartTitle?.trim() && !score.Lines[start].IsReferenceLine &&
          !score.Lines[starts[position - 1]].IsReferenceLine && <Button type="button" size="xs" variant="outline"
          disabled={busy} onClick={() => { setRename(undefined); setFoldAt(undefined); setJoinAt(start); }}>并入上一段…</Button>}
        {foldSources[position].length > 0 &&
          <Button type="button" size="xs" variant="outline" disabled={busy}
            onClick={() => { setRename(undefined); setJoinAt(undefined); setFoldAt(start); }}>折为反复引用…</Button>}
      </div>
      {rename?.start === start && <form className="flex w-full flex-wrap items-center gap-2" onSubmit={async (event) => {
        event.preventDefault();
        if (!busy && rename.title.trim() && await edit({ kind: "setPartTitle", index: start, title: rename.title }, start)) {
          setRename(undefined);
        }
      }}>
        <Input autoFocus aria-label="段落名称" className="min-w-32 flex-1" value={rename.title} disabled={busy}
          onChange={(event) => setRename({ start, title: event.target.value })} />
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setRename(undefined)}>取消</Button>
        <Button type="submit" size="sm" disabled={busy || !rename.title.trim()}>保存段名</Button>
      </form>}
      {joinAt === start && <div className="flex w-full flex-wrap items-center gap-2 text-sm">
        <span className="mr-auto">移除此处分段和本段反复标记，保留歌词和和弦。</span>
        <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setJoinAt(undefined)}>取消</Button>
        <Button type="button" size="xs" disabled={busy} onClick={async () => {
          if (await edit({ kind: "setPartTitle", index: start, title: "" }, start)) setJoinAt(undefined);
        }}>确认合并</Button>
      </div>}
      {foldAt === start && foldSources[position].length > 0 && <form className="flex w-full flex-wrap items-end gap-2 text-sm" onSubmit={(event) => foldPart(event, start)}>
        <label className="grid gap-1 text-xs font-medium">保留并引用原段
          <NativeSelect name="referenceSource" disabled={busy} required>
            {foldSources[position].map((index) =>
              <NativeSelectOption key={starts[index]} value={starts[index]}>{index + 1}. {partLabel(score, starts[index], index)}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setFoldAt(undefined)}>取消</Button>
        <Button type="submit" size="xs" disabled={busy}>确认折叠</Button>
        <p className="m-0 w-full text-xs text-muted-foreground">本段将缩成一行反复提示。两段有不同编配或包含六线谱间奏时会保留原谱。</p>
      </form>}
    </li>)}
    </ol>
    </div>
    <div className="studio-dialog-footer">
      <Button type="button" variant="outline" disabled={busy} onClick={dismiss}>取消</Button>
      <Button type="button" disabled={busy || !changed} onClick={apply}>应用到曲谱</Button>
    </div>
  </div>;
}

function chordRuler(text: string, chords: Score["Lines"][number]["Chords"]) {
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let ruler = "";
  for (const chord of [...chords].sort((a, b) => a.Position - b.Position || Number(b.BeforeChar) - Number(a.BeforeChar))) {
    let offset = 0;
    for (const { segment } of graphemes.segment(text.slice(0, Math.max(0, chord.Position)))) {
      offset += (segment.codePointAt(0) ?? 0) > 0x024f ? 2 : 1;
    }
    if (chord.BeforeChar) offset = Math.max(0, offset - 1);
    ruler += " ".repeat(offset < ruler.length ? 1 : offset - ruler.length) + chord.Name;
  }
  return ruler;
}

type StackedDraft = { text: string; alternate: string[] };

function StackedLyrics({ score, busy, focusLine, edit, close }: Props & { close: () => void }) {
  const lines = score.Lines.flatMap((line, index) => line.IsReferenceLine ? [] : [index]);
  const [index, setIndex] = useState(focusLine !== undefined && lines.includes(focusLine) ? focusLine : lines[0]);
  const [drafts, setDrafts] = useState<Record<number, StackedDraft>>({});
  const [aligning, setAligning] = useState(false);
  const [alignError, setAlignError] = useState("");
  const verses = useRef<HTMLDivElement>(null);
  const line = score.Lines[index];
  if (!line) return <p className="p-4">当前没有可编辑的歌词。</p>;
  const draft = drafts[index] ?? { text: line.Text, alternate: line.AltLyrics.length ? line.AltLyrics : [""] };
  const changedRows = lines.flatMap((index) => {
    const saved = score.Lines[index];
    const entry = drafts[index];
    return entry && (entry.text !== saved.Text || entry.alternate.join("\n") !== saved.AltLyrics.join("\n"))
      ? [{ index, ...entry }] : [];
  });
  const unavailable = busy || aligning;
  function update(next: StackedDraft) {
    setDrafts((existing) => ({ ...existing, [index]: next }));
  }
  async function alignBySpaces() {
    setAligning(true);
    setAlignError("");
    try {
      const aligned = await invoke<string>("align_stacked_lyrics", {
        primary: draft.text, alternate: draft.alternate.join("\n"),
      });
      update({ ...draft, alternate: aligned.split("\n") });
    } catch (error) {
      setAlignError(String(error));
    } finally {
      setAligning(false);
    }
  }
  return <form className="flex min-h-0 flex-auto flex-col overflow-hidden" onSubmit={async (event) => {
    event.preventDefault();
    if (!unavailable && changedRows.length && await edit({ kind: "updateStackedRows", rows: changedRows }, index)) close();
  }}>
    <div className="studio-dialog-body grid gap-3 p-5">
      <label className="grid gap-1 text-xs font-medium">
        选择歌词行
        <NativeSelect className="w-full" disabled={unavailable} value={index} onChange={(event) => {
          setIndex(Number(event.target.value));
          setAlignError("");
        }}>
          {lines.map((line) => <NativeSelectOption key={line} value={line}>{lineLabel(score, line)}</NativeSelectOption>)}
        </NativeSelect>
      </label>
      <div className="overflow-hidden rounded-lg border border-border">
        <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2 border-b border-border bg-secondary p-2 text-sm">
          <span>和弦字位</span>
          <pre className="overflow-x-auto px-3 font-mono text-primary">{chordRuler(draft.text, line.Chords) || "尚未放置和弦"}</pre>
        </div>
        <div ref={verses} className="grid gap-2 p-2">
          <label className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2 text-sm">
            第 1 遍
            <Input className="font-mono" value={draft.text} disabled={unavailable}
              onChange={(event) => update({ ...draft, text: event.target.value })} />
          </label>
          {draft.alternate.map((verse, at) => <div key={at} className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-center gap-2 text-sm">
            <label htmlFor={`stacked-verse-${at}`}>第 {at + 2} 遍</label>
            <Input id={`stacked-verse-${at}`} className="font-mono" value={verse} disabled={unavailable}
              onChange={(event) => update({ ...draft, alternate: draft.alternate.map((value, row) => row === at ? event.target.value : value) })} />
            <Button type="button" size="xs" variant="ghost" aria-label={`移除第 ${at + 2} 遍`} disabled={unavailable}
              onClick={() => update({ ...draft, alternate: draft.alternate.filter((_, row) => row !== at) })}>移除</Button>
          </div>)}
        </div>
      </div>
      {alignError && <p className="m-0 text-sm text-destructive" role="alert">{alignError}</p>}
    </div>
    <div className="studio-dialog-footer justify-start">
      <Button type="button" size="sm" variant="outline" disabled={unavailable} onClick={() => {
        update({ ...draft, alternate: [...draft.alternate, ""] });
        requestAnimationFrame(() => verses.current?.querySelector<HTMLInputElement>(`#stacked-verse-${draft.alternate.length}`)?.focus());
      }}>添加一遍</Button>
      <Button className="mr-auto" type="button" size="sm" variant="outline" disabled={unavailable || !draft.text.trim() || !draft.alternate.some((verse) => verse.trim())}
        onClick={() => void alignBySpaces()}>{aligning ? "正在对齐…" : "空格对齐"}</Button>
      <Button type="button" size="sm" variant="outline" disabled={unavailable} onClick={close}>取消</Button>
      <Button type="submit" size="sm" disabled={unavailable || !changedRows.length}>保存歌词{changedRows.length > 1 ? `（${changedRows.length} 句）` : ""}</Button>
    </div>
  </form>;
}

function MergeStackedParts({ score, busy, edit, close }: Props & { close: () => void }) {
  const starts = scorePartStarts(score);
  const available = starts.filter((index) => !score.Lines[index].IsReferenceLine);
  const [target, setTarget] = useState(available[0]);
  const [source, setSource] = useState(available[1]);
  const [failed, setFailed] = useState(false);
  const choices = available.map((index) =>
    <NativeSelectOption key={index} value={index}>{partLabel(score, index, starts.indexOf(index))} · 第 {index + 1} 句</NativeSelectOption>);
  return <form className="flex min-h-0 flex-auto flex-col overflow-hidden" onSubmit={async (event) => {
    event.preventDefault();
    if (busy || target === source || source === undefined || target === undefined) return;
    const reveal = source < target ? target - ((starts.find((at) => at > source) ?? score.Lines.length) - source) : target;
    if (await edit({ kind: "stackParts", target, source }, reveal)) close();
    else setFailed(true);
  }}>
    <div className="studio-dialog-body grid gap-3 p-5">
      <label className="grid gap-1 text-xs font-medium">主段落
        <NativeSelect className="w-full" disabled={busy} value={target} onChange={(event) => setTarget(Number(event.target.value))}>{choices}</NativeSelect>
      </label>
      <label className="grid gap-1 text-xs font-medium">并入叠行的段落
        <NativeSelect className="w-full" disabled={busy} value={source} onChange={(event) => setSource(Number(event.target.value))}>{choices}</NativeSelect>
      </label>
      <p className="m-0 text-xs text-muted-foreground">来源歌词并入主段，来源段落从谱面移除。</p>
      {failed && <p role="alert" className="m-0 text-xs text-destructive">请确认两段句数和和弦字位兼容，且来源段落没有间奏或反复引用。</p>}
    </div>
    <div className="studio-dialog-footer">
      <Button type="button" variant="outline" disabled={busy} onClick={close}>取消</Button>
      <Button type="submit" disabled={busy || available.length < 2 || target === source}>合并为叠行</Button>
    </div>
  </form>;
}

export function ScoreArrangement(props: Props) {
  const [panel, setPanel] = useState<Panel | undefined>(props.initialPanel);
  const [draft, setDraft] = useState<{ target: ScoreRevision; score: Score; edits: LyricStructureEdit[]; reveal?: number }>();
  const [previewing, setPreviewing] = useState(false);
  const previewLock = useRef(false);
  const busy = props.busy || previewing;
  const stale = !!draft && !isSameScoreRevision(draft.target, props.target);
  const trigger = useRef<HTMLButtonElement>(null);
  const transferring = useRef(false);
  function show(next: Panel) {
    transferring.current = true;
    setPanel(next);
  }
  function run(action: Action) {
    transferring.current = action !== "compact";
    props.action(action);
  }
  const { onPanelClose, onDraftChange } = props;
  const close = useCallback(() => {
    if (props.busy || previewLock.current) return;
    setDraft(undefined);
    setPanel(undefined);
    onPanelClose?.();
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }, [onPanelClose, props.busy]);
  const arrangementDirty = panel === "order" && !!draft;
  useEffect(() => {
    if (!onDraftChange) return;
    onDraftChange(arrangementDirty ? { dirty: true, discard: close } : null);
    return () => onDraftChange(null);
  }, [arrangementDirty, close, onDraftChange]);
  async function editDraft(edit: LyricStructureEdit, reveal?: number) {
    if (props.busy || previewLock.current || stale) return;
    previewLock.current = true;
    setPreviewing(true);
    try {
      const edits = [...(draft?.edits ?? []), edit];
      const score = await props.previewEdits(edits);
      if (score) setDraft({ target: props.target, score, edits, reveal: reveal ?? draft?.reveal });
      return score;
    } finally {
      previewLock.current = false;
      setPreviewing(false);
    }
  }
  return <>
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild><Button ref={trigger} type="button" size="sm" variant="outline" disabled={props.busy}>编排<ChevronDown className="size-3.5 opacity-70" aria-hidden="true" /></Button></DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="library-menu" align="end" sideOffset={5} collisionPadding={8}
          onCloseAutoFocus={(event) => {
            if (transferring.current) { event.preventDefault(); transferring.current = false; }
          }}>
          <DropdownMenu.Item className="library-menu-item" onSelect={() => run("batch")}>批量编辑整首歌词…</DropdownMenu.Item>
          {panels.map(({ id, label }) => <DropdownMenu.Item key={id} className="library-menu-item"
            disabled={id === "merge" ? scorePartStarts(props.score).filter((start) => !props.score.Lines[start].IsReferenceLine).length < 2
              : id !== "insert" && !props.score.Lines.length} onSelect={() => show(id)}>
            {id === "order" ? "段落编排（排序、分段与反复）…" : label}
          </DropdownMenu.Item>)}
          <DropdownMenu.Item className="library-menu-item" disabled={!props.score.Lines.length}
            onSelect={() => run("compact")}>一键紧凑排版（去空格＋合句）</DropdownMenu.Item>
          <DropdownMenu.Separator className="library-menu-separator" />
          <DropdownMenu.Item className="library-menu-item" onSelect={() => run("tab")}>添加 / 管理六线谱…</DropdownMenu.Item>
          <DropdownMenu.Item className="library-menu-item" disabled={!props.score.Lines.some((line) => line.Chords.length)}
            onSelect={() => run("transpose")}>按调名批量移调…</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    {panel && <StudioInspector
      label={panels.find(({ id }) => id === panel)!.label}
      wide={panel === "order" || panel === "stack"}
      busy={busy}
      dirty={panel === "order" && !!draft}
      dirtyPrompt="段落编排改动尚未应用，确定放弃本次编排吗？"
      feedback={props.feedback}
      close={close}
    >
      {stale && <p role="alert">原曲已修改，无法应用旧编排。请关闭后重新编排。</p>}
      {panel === "insert" ? <InsertPart {...props} close={close} />
        : panel === "order" ? <ArrangeParts {...props} busy={busy || stale} score={draft?.score ?? props.score} edit={editDraft}
          close={close} changed={!!draft} apply={async () => {
            if (draft && !stale && !previewLock.current && await props.edit({ kind: "batch", edits: draft.edits }, draft.reveal, draft.target)) close();
          }} />
        : panel === "merge" ? <MergeStackedParts {...props} close={close} /> : <StackedLyrics {...props} close={close} />}
    </StudioInspector>}
  </>;
}
