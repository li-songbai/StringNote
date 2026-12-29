import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { chordAlternatives, selectedVoicing, type Voicing, type Voicings } from "@/chord-diagram";
import { ConfirmDialog, StudioDialog, StudioInspector, type DialogFeedback } from "@/components/studio-dialog";
import {
  chordNameKey,
  computeNeighborVoicingPositions,
  countMatchingChords,
  handPosition,
  type CopyNextConfirmState,
} from "@/features/compose";
import type { Chord, Score } from "@/score";
import type { GuitarTone, Message } from "@/session";
import type { ChordEdit } from "@/components/score-editor";
import { ChordDiagram } from "./paper-chord-diagram";

export interface VoicingDialogState {
  line: number;
  index: number;
  anchor: HTMLElement;
  selectedId: string;
  all: boolean;
  alternative?: string;
}

export interface ChordReplacementState {
  line: number;
  index: number;
  source: string;
  name: string;
  count: number;
}

export function PaperVoicingDialog({
  score,
  voicings,
  voicingDialog,
  setVoicingDialog,
  tone,
  busy,
  feedback,
  message,
  editChord,
  onAudition,
  onClose,
}: {
  score: Score;
  voicings: Voicings;
  voicingDialog: VoicingDialogState;
  setVoicingDialog: (next: VoicingDialogState) => void;
  tone: GuitarTone;
  busy: boolean;
  feedback: DialogFeedback;
  message: Message;
  editChord: (line: number, edit: ChordEdit) => Promise<Score | undefined>;
  onAudition: (chord: Chord, shape?: Voicing) => void;
  onClose: () => void;
}) {
  const dialogChord = score.Lines[voicingDialog.line]?.Chords[voicingDialog.index];
  const dialogShapes = dialogChord && Array.isArray(voicings[dialogChord.Name])
    ? voicings[dialogChord.Name].filter((shape) => !shape.suggestionOnly)
    : undefined;
  const dialogShape = selectedVoicing(dialogShapes, voicingDialog.selectedId);
  const neighborPositions = useMemo(
    () => computeNeighborVoicingPositions(score, voicingDialog.line, voicingDialog.index, voicings),
    [score, voicingDialog.line, voicingDialog.index, voicings],
  );
  const beforeChord = neighborPositions.find((item) => item.label === "前");
  const afterChord = neighborPositions.find((item) => item.label === "后");
  const alternatives = useMemo(
    () => chordAlternatives(dialogChord?.Name ?? "", beforeChord?.name, afterChord?.name),
    [dialogChord?.Name, beforeChord?.name, afterChord?.name],
  );
  const [variants, setVariants] = useState<Voicings>({});
  useEffect(() => {
    if (!alternatives.length) return;
    let cancelled = false;
    void invoke<Voicings>("score_chord_voicings", { names: alternatives.map((item) => item.name) })
      .then((result) => { if (!cancelled) setVariants(result); })
      .catch((error) => { if (!cancelled) message(String(error), true); });
    return () => { cancelled = true; };
  }, [alternatives, message]);

  if (!dialogChord || !dialogShape) return null;
  const alternative = voicingDialog.alternative;
  const previewShape = alternative ? variants[alternative]?.[0] : dialogShape;
  const shiftedFrets = (shape: Voicing) =>
    neighborPositions.reduce((sum, neighbor) => sum + Math.abs(handPosition(shape) - neighbor.fret), 0);
  const nearest = dialogShapes?.length && neighborPositions.length
    ? Math.min(...dialogShapes.map(shiftedFrets))
    : undefined;
  const dialogSameChordCount = countMatchingChords(score, dialogChord.Name);

  const saveDialogVoicing = async (shape: Voicing) => {
    if (busy || score.Lines[voicingDialog.line]?.IsReferenceLine) return;
    if (alternative) {
      if (await editChord(voicingDialog.line, {
        kind: "set", name: alternative, position: dialogChord.Position, beforeChar: !!dialogChord.BeforeChar,
      })) onClose();
      return;
    }
    if (await editChord(voicingDialog.line, {
      kind: "setVoicing", chordIndex: voicingDialog.index, shapeId: shape.id, all: voicingDialog.all,
    })) onClose();
  };

  return (
    <StudioInspector
      label={dialogChord.Name + " · 指法与和声"}
      subtitle="单击试听，双击应用把位 · 改和弦只影响当前一处"
      wide busy={busy} feedback={feedback} mobileClassName="studio-grip-dialog" close={onClose}
    >
      <div className="grip-panel studio-dialog-body">
        {alternatives.length > 0 && (
          <section>
            <h3>低音与色彩 <small>{[beforeChord?.name, alternative ?? dialogChord.Name, afterChord?.name].filter(Boolean).join("  →  ")}</small></h3>
            <div className="chord-colors">
              {alternatives.map((item) => {
                const shape = variants[item.name]?.[0];
                return shape && (
                  <button type="button" key={item.name} disabled={busy} aria-pressed={alternative === item.name}
                    onClick={() => {
                      setVoicingDialog({ ...voicingDialog, alternative: item.name, all: false });
                      onAudition({ ...dialogChord, Name: item.name }, shape);
                    }}>
                    <strong>{item.name}</strong>
                    <small>{item.walk ? "下行 " : ""}{item.hint}</small>
                  </button>
                );
              })}
            </div>
          </section>
        )}
        <h3>{dialogChord.Name} 的按法 <small>选择原和弦指法可取消改和弦</small></h3>
        <div className="grip-grid" role="group" aria-label="候选把位">
          {dialogShapes?.map((shape, index) => (
            <button key={shape.id} type="button" disabled={busy} autoFocus={shape.id === dialogShape.id}
              aria-pressed={!alternative && shape.id === dialogShape.id} className="min-w-0 text-sm [&_svg]:max-w-full"
              onClick={() => {
                setVoicingDialog({ ...voicingDialog, alternative: undefined, selectedId: shape.id });
                onAudition(dialogChord, shape);
              }} onDoubleClick={() => void saveDialogVoicing(shape)}>
              <span>{shape.family ? `${shape.family} 型` : `指法 ${index + 1}`}{shape.id === selectedVoicing(dialogShapes, dialogChord.ShapeId)?.id ? " · 当前" : ""}</span>
              <ChordDiagram name={dialogChord.Name} shape={shape} />
              {neighborPositions.length > 0 && (
                <span className="text-xs text-muted-foreground">
                  {neighborPositions.map(({ label, fret }) => `${label}移 ${Math.abs(handPosition(shape) - fret)} 品`).join(" · ")}
                </span>
              )}
              <small>{nearest !== undefined && shiftedFrets(shape) === nearest ? "衔接推荐"
                : shape.frets.filter((f) => (f ?? 0) > 0).length <= 3 && Math.max(...shape.frets.map((f) => f ?? 0)) <= 3
                  ? "简易按法" : handPosition(shape) + " 品起"}</small>
            </button>
          ))}
        </div>
      </div>
      <div className="grip-footer studio-dialog-footer justify-between">
        {alternative && previewShape ? (
          <div className="grip-preview"><ChordDiagram name={alternative} shape={previewShape} />
            <strong>{dialogChord.Name} → {alternative} · 仅此处</strong></div>
        ) : (!dialogShape.id.startsWith("pinned:") && dialogSameChordCount > 1) ? (
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={voicingDialog.all} disabled={busy || score.Lines[voicingDialog.line]?.IsReferenceLine}
              onChange={(event) => setVoicingDialog({ ...voicingDialog, all: event.target.checked })} />
            同步替换全曲同名「{dialogChord.Name}」（共 {dialogSameChordCount} 处）
          </label>
        ) : <span className="text-xs text-muted-foreground">仅修改当前这一处把位</span>}
        <div className="flex flex-wrap justify-end gap-1.5">
          <Button type="button" size="sm" variant="outline" disabled={busy || !previewShape} onClick={() => {
            const frets = [beforeChord?.shape, previewShape, afterChord?.shape].flatMap((shape) => (shape ? [shape.frets] : []));
            void invoke("audition_score_progression", { frets, capo: String(score.Capo ?? ""), tone, bpm: score.Bpm || 80 })
              .catch((error) => message(String(error), true));
          }}>试听衔接</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
          <Button type="button" size="sm" disabled={busy || score.Lines[voicingDialog.line]?.IsReferenceLine}
            onClick={() => void saveDialogVoicing(dialogShape)}>
            {alternative ? "换为 " + alternative : voicingDialog.all && dialogSameChordCount > 1 ? `应用把位（全曲 ${dialogSameChordCount} 处）` : "应用此把位"}
          </Button>
        </div>
      </div>
    </StudioInspector>
  );
}

export function PaperConfirmAndReplaceDialogs({
  score,
  busy,
  feedback,
  firstChordLine,
  copyNextConfirm,
  setCopyNextConfirm,
  onCopyToNextLine,
  clearChords,
  setClearChords,
  replacement,
  setReplacement,
  editChord,
}: {
  score: Score;
  busy: boolean;
  feedback: DialogFeedback;
  firstChordLine: number;
  copyNextConfirm?: CopyNextConfirmState;
  setCopyNextConfirm: (next: CopyNextConfirmState | undefined) => void;
  onCopyToNextLine: (from: number, returnFocus?: HTMLElement | null) => void;
  clearChords: boolean;
  setClearChords: (open: boolean) => void;
  replacement?: ChordReplacementState;
  setReplacement: (next: ChordReplacementState | undefined) => void;
  editChord: (line: number, edit: ChordEdit) => Promise<Score | undefined>;
}) {
  return (
    <>
      {copyNextConfirm && (
        <ConfirmDialog
          label="替换下一句和弦" confirmLabel={`替换第 ${copyNextConfirm.to + 1} 句和弦`}
          busy={busy} confirmDisabled={copyNextConfirm.score !== score} feedback={feedback}
          close={() => {
            const focusTarget = copyNextConfirm.returnFocus;
            setCopyNextConfirm(undefined);
            requestAnimationFrame(() => { if (focusTarget?.isConnected) focusTarget.focus({ preventScroll: true }); });
          }}
          onConfirm={() => {
            const action = copyNextConfirm;
            setCopyNextConfirm(undefined);
            onCopyToNextLine(action.from, action.returnFocus);
          }}
        >
          <div className="grid gap-1.5">
            <strong>第 {copyNextConfirm.to + 1} 句已有和弦。</strong>
            <span className="text-muted-foreground">
              将用第 {copyNextConfirm.from + 1} 句的和弦（{score.Lines[copyNextConfirm.from]?.Chords.map((c) => c.Name).join(" - ") || "无"}）
              替换第 {copyNextConfirm.to + 1} 句现有的（{score.Lines[copyNextConfirm.to]?.Chords.map((c) => c.Name).join(" - ") || "无"}），不改歌词，可撤销。
            </span>
            {copyNextConfirm.score !== score && <p role="alert" className="m-0 text-xs text-destructive">曲谱已变化，请关闭后重新选句。</p>}
          </div>
        </ConfirmDialog>
      )}
      {clearChords && (
        <ConfirmDialog
          label="清空和弦" confirmLabel="确定清空" busy={busy} confirmDisabled={firstChordLine < 0} feedback={feedback}
          close={() => setClearChords(false)}
          onConfirm={async () => { if (await editChord(firstChordLine, { kind: "clearAll" })) setClearChords(false); }}
        >
          确定清空整首歌词上的 <strong>{score.Lines.reduce((count, line) => count + line.Chords.length, 0)}</strong> 处和弦标记？歌词和六线谱会保留，可撤销。
        </ConfirmDialog>
      )}
      {replacement && (
        <StudioDialog label="批量替换全曲和弦" description="仅替换全曲歌词中的同名和弦标记，保留位置与歌词，支持撤销。"
          size="confirm" editor={{ busy, feedback }} close={() => { if (!busy) setReplacement(undefined); }}>
          <form className="grid gap-3.5 p-4" onSubmit={async (event) => {
            event.preventDefault();
            if (busy || !replacement.name.trim() || chordNameKey(replacement.name) === chordNameKey(replacement.source)) return;
            if (await editChord(replacement.line, { kind: "replaceAll", chordIndex: replacement.index, name: replacement.name })) {
              setReplacement(undefined);
            }
          }}>
            <label htmlFor="paper-replace-chord" className="text-sm">将全曲 {replacement.count} 处「{replacement.source}」替换为</label>
            <Input autoFocus id="paper-replace-chord" maxLength={32} placeholder="例如 F#7、G#m7"
              value={replacement.name} disabled={busy} onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setReplacement({ ...replacement, name: event.target.value })} />
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setReplacement(undefined)}>取消</Button>
              <Button type="submit" size="sm" disabled={busy || !replacement.name.trim()
                || chordNameKey(replacement.name) === chordNameKey(replacement.source)}>全曲替换</Button>
            </div>
          </form>
        </StudioDialog>
      )}
    </>
  );
}
