import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { StudioSelect } from "@/components/studio-select";
import type { Score } from "@/score";
import type { Transpose } from "@/session";

interface Props {
  score: Score;
  busy: boolean;
  focusLine?: { index: number; seq: number };
  editLyric: (line: number, text: string, alternate: string) => void;
  editStructure: (edit: LyricStructureEdit) => Promise<Score | undefined>;
  moveChord: (line: number, chord: number, position: number, beforeChar: boolean) => void;
  editChord: (line: number, edit: ChordEdit) => void;
  transpose: (edit: Transpose) => void;
}

export type ChordEdit =
  | { kind: "clearAll" }
  | { kind: "pasteLine"; sourceText: string; chords: Score["Lines"][number]["Chords"]; wholePart?: boolean }
  | { kind: "set"; name: string; position: number; beforeChar: boolean }
  | { kind: "setVoicing"; chordIndex: number; shapeId: string; all: boolean }
  | { kind: "setLocalFingering"; chordIndex: number; expectedName: string; expectedPosition: number; expectedBeforeChar: boolean; expectedShapeId: string; frets: (number | null)[]; fingers: number[] }
  | { kind: "replaceAll"; chordIndex: number; name: string }
  | { kind: "remove"; chordIndex: number };

export type LyricStructureEdit =
  | { kind: "batch"; edits: LyricStructureEdit[] }
  | { kind: "autoSegment" }
  | { kind: "insert" | "remove"; index: number }
  | { kind: "split"; index: number; text: string; position: number }
  | { kind: "setPartTitle"; index: number; title: string }
  | { kind: "setPartRepeat"; index: number; count: number }
  | { kind: "stackParts"; target: number; source: number }
  | { kind: "stackSelectedParts"; starts: number[] }
  | { kind: "expandStacked"; start?: number }
  | { kind: "copyPartChords"; starts: number[] }
  | { kind: "foldDuplicatePart"; source: number; duplicate: number }
  | { kind: "replaceAllLyrics"; text: string }
  | { kind: "updateStackedRows"; rows: { index: number; text: string; alternate: string[] }[] }
  | { kind: "compactLayout"; rows: { text: string; alternate: string[] }[]; joins: { index: number; separator: string }[] }
  | { kind: "swapParts"; leftStart: number }
  | { kind: "insertPart"; index: number; source: PartSource };

export type PartSource =
  | { kind: "new"; title: string; lyrics: string }
  | { kind: "copy"; start: number; title: string; includeChords: boolean }
  | { kind: "reference"; start: number };

export function scorePartStarts(score: Score) {
  return score.Lines.flatMap((line, index) =>
    index === 0 || line.PartTitle?.trim() || line.IsReferenceLine || score.Lines[index - 1].IsReferenceLine ? [index] : []);
}

export function ScoreEditor({ score, busy, focusLine, editLyric, editStructure, moveChord, editChord, transpose }: Props) {
  const [lineIndex, setLine] = useState(0);
  useEffect(() => {
    if (focusLine && focusLine.index >= 0 && focusLine.index < score.Lines.length) {
      setLine(focusLine.index);
    }
  }, [focusLine, score.Lines.length]);
  const [chordIndex, setChord] = useState(0);
  const [lyric, setLyric] = useState("");
  const [alternate, setAlternate] = useState("");
  const [partTitle, setPartTitle] = useState("");
  const [position, setPosition] = useState("");
  const [chordName, setChordName] = useState("");
  const [before, setBefore] = useState(false);
  const key = score.SelectedKey?.trim() || score.OriginalKey?.trim() || "C";
  const [source, setSource] = useState(key);
  const [target, setTarget] = useState("");
  const selectedLine = Math.min(lineIndex, score.Lines.length - 1);
  const line = score.Lines[selectedLine];
  const selectedChord = Math.min(chordIndex, (line?.Chords.length ?? 0) - 1);
  const chord = line?.Chords[selectedChord];
  let offset = 0;
  const positions = Array.from(line?.Text ?? "", (character) => {
    const start = offset;
    offset += character.length;
    return { offset: start, label: character.trim() || "空格" };
  });
  positions.push({ offset, label: "行末" });

  useEffect(() => {
    setLyric(line?.Text ?? "");
    setAlternate(line?.AltLyrics.join("\n") ?? "");
    setPartTitle(line?.PartTitle ?? "");
  }, [line, selectedLine]);
  useEffect(() => {
    setPosition(chord ? String(chord.Position) : "0");
    setBefore(chord?.BeforeChar ?? false);
    setChordName(chord?.Name ?? "");
  }, [chord, selectedLine, selectedChord]);
  useEffect(() => setSource(key), [key]);

  async function insertLine() {
    const index = selectedLine + 1;
    if (await editStructure({ kind: "insert", index })) {
      setLine(index);
      setChord(0);
    }
  }

  if (!line) return (
    <Card id="editor" className="panel">
      <div className="col-span-full grid justify-items-center gap-2.5 py-6 text-center text-xs text-muted-foreground">
        <p className="m-0">当前曲谱还没有歌词行，可先添加第一行歌词再放置和弦。</p>
        <Button type="button" disabled={busy} onClick={() => void insertLine()}>添加歌词行</Button>
      </div>
    </Card>
  );
  const partStarts = scorePartStarts(score);
  const part = partStarts.reduce((selected, index, partIndex) => index <= selectedLine ? partIndex : selected, 0);
  const start = partStarts[part];
  const previous = partStarts[part - 1];
  const next = partStarts[part + 1];

  async function movePart(up: boolean) {
    const leftStart = up ? previous : start;
    const rightEnd = partStarts[part + 2] ?? score.Lines.length;
    const movedLine = selectedLine + (up ? previous - start : rightEnd - next);
    if (await editStructure({ kind: "swapParts", leftStart })) setLine(movedLine);
  }

  const hasChords = score.Lines.some((item) => item.Chords.length > 0);
  const validPosition = positions.some((item) => String(item.offset) === position);
  const occupied = validPosition && line.Chords.some((item) =>
    item.Position === Number(position) && item.BeforeChar === before);

  return (
    <Card id="editor" className="panel">
      <section className="score-edit-section score-edit-lyrics" aria-label="歌词">
        <h3>歌词</h3>
        <label htmlFor="line">歌词行</label>
        <StudioSelect id="line" label="歌词行" value={selectedLine} disabled={busy}
          options={score.Lines.map((item, index) => [index, item.Text || item.PartTitle || `第 ${index + 1} 行`])}
          onChange={(value) => { setLine(Number(value)); setChord(0); }} />
        <form id="lyric-form" onSubmit={(event) => {
          event.preventDefault();
          if (!line.IsReferenceLine) editLyric(selectedLine, lyric, alternate);
        }}>
          <label htmlFor="lyric">歌词</label>
          <Input id="lyric" value={lyric} disabled={busy || line.IsReferenceLine} onChange={(event) => setLyric(event.target.value)} />
          <details>
            <summary className="cursor-pointer">叠行歌词{line.AltLyrics.length > 0 && `（${line.AltLyrics.length} 行）`}</summary>
            <label htmlFor="alternate-lyrics" className="sr-only">叠行歌词，每遍一行</label>
            <Textarea id="alternate-lyrics" rows={3} value={alternate} disabled={busy || line.IsReferenceLine}
              className="mt-2"
              placeholder="每遍歌词各占一行" onChange={(event) => setAlternate(event.target.value)} />
          </details>
          <div className="tab-actions">
            <Button type="submit" variant="outline" disabled={busy || line.IsReferenceLine}>保存歌词</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void insertLine()}>下方插入</Button>
            <Button type="button" variant="outline" disabled={busy}
              onClick={() => void editStructure({ kind: "remove", index: selectedLine })}>删除歌词行</Button>
          </div>
        </form>
      </section>
      <section className="score-edit-section" aria-label="段落">
        <h3>段落</h3>
        <form onSubmit={(event) => {
          event.preventDefault();
          void editStructure({ kind: "setPartTitle", index: selectedLine, title: partTitle });
        }}>
          <label htmlFor="part-title">段落标题</label>
          <Input id="part-title" value={partTitle} placeholder="例如 副歌" disabled={busy || line.IsReferenceLine}
            onChange={(event) => setPartTitle(event.target.value)} />
          <Button type="submit" variant="outline" disabled={busy || line.IsReferenceLine || partTitle.trim() === (line.PartTitle ?? "").trim()}>
            {partTitle.trim() ? "保存段落标题" : "清除段落标题"}
          </Button>
          <div className="tab-actions">
            <Button type="button" variant="outline" disabled={busy || previous === undefined}
              onClick={() => void movePart(true)}>段落上移</Button>
            <Button type="button" variant="outline" disabled={busy || next === undefined}
              onClick={() => void movePart(false)}>段落下移</Button>
          </div>
        </form>
      </section>
      <section className="score-edit-section" aria-label="和弦">
        <h3>和弦</h3>
        <label htmlFor="chord">当前和弦</label>
        <StudioSelect id="chord" label="当前和弦" value={chord ? selectedChord : -1} disabled={busy || !chord}
          options={chord ? line.Chords.map((item, index) => [index, item.Name]) : [[-1, "当前行暂无和弦"]]}
          onChange={(value) => setChord(Number(value))} />
        <form onSubmit={(event) => {
          event.preventDefault();
          if (validPosition && chordName.trim()) {
            editChord(selectedLine, { kind: "set", name: chordName, position: Number(position), beforeChar: before });
          }
        }}>
          <label htmlFor="chord-name">和弦名称</label>
          <Input id="chord-name" value={chordName} placeholder="例如 Am7 或 G/B" disabled={busy}
            required onChange={(event) => setChordName(event.target.value)} />
          <label htmlFor="position">落点</label>
          <StudioSelect id="position" label="落点" value={validPosition ? position : ""} disabled={busy}
            options={positions.map((item, index) => [item.offset, item.label === "行末" ? item.label : `${index + 1} · ${item.label}`])}
            onChange={setPosition} />
          <label className="check cursor-pointer"><input id="before" type="checkbox" className="size-4 shrink-0" checked={before} disabled={busy}
            onChange={(event) => setBefore(event.target.checked)} />放在字前</label>
          <div className="tab-actions">
            <Button type="submit" disabled={busy || !validPosition || !chordName.trim()}>
              {occupied ? "替换落点和弦" : "添加和弦"}
            </Button>
            <Button id="apply" type="button" variant="outline" disabled={busy || !chord || !validPosition}
              onClick={() => moveChord(selectedLine, selectedChord, Number(position), before)}>移动和弦</Button>
            <Button type="button" variant="outline" disabled={busy || !chord}
              onClick={() => editChord(selectedLine, { kind: "remove", chordIndex: selectedChord })}>删除所选和弦</Button>
          </div>
        </form>
      </section>
      <section id="transpose" className="score-edit-section score-edit-transpose">
        <h3>选调 <output id="selected-key" aria-live="polite">{key}</output></h3>
        <div className="tab-actions">
          <Button id="lower-key" type="button" variant="outline" disabled={busy || !hasChords}
            onClick={() => transpose({ kind: "semitones", amount: -1 })}>降半音</Button>
          <Button id="raise-key" type="button" variant="outline" disabled={busy || !hasChords}
            onClick={() => transpose({ kind: "semitones", amount: 1 })}>升半音</Button>
        </div>
        <details>
          <summary>按调名移调</summary>
          <form id="transpose-by-key" onSubmit={(event) => {
            event.preventDefault();
            transpose({ kind: "keys", fromKey: source, toKey: target });
          }}>
            <label htmlFor="source-key">原和弦调</label>
            <Input id="source-key" value={source} disabled={busy} onChange={(event) => setSource(event.target.value)} required />
            <label htmlFor="target-key">目标选调</label>
            <Input id="target-key" value={target} placeholder="G 或 Am" disabled={busy}
              onChange={(event) => setTarget(event.target.value)} required />
            <Button id="apply-key" type="submit" disabled={busy || !hasChords}>移调</Button>
          </form>
        </details>
      </section>
    </Card>
  );
}
