import { useLayoutEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { selectedVoicing, type Voicing } from "@/chord-diagram";
import type { PaperPickerState } from "@/features/compose";
import { resolveChordPickerPrimaryAction } from "@/lyric-draft";
import type { Chord, Score } from "@/score";
import type { DialogFeedback } from "@/components/studio-dialog";
import { ChordDiagram, PaperPickerSurface } from "./paper-chord-diagram";

export interface PaperChordPickerProps {
  score: Score;
  picker: PaperPickerState;
  pickerForm: RefObject<HTMLFormElement | null>;
  existing?: Chord;
  shapes?: Voicing[];
  selected?: Voicing;
  name: string;
  setName: (name: string) => void;
  before: boolean;
  setBefore: (before: boolean) => void;
  setShapeId: (shapeId: string) => void;
  applyAllVoicings: boolean;
  setApplyAllVoicings: (all: boolean) => void;
  sameChordCount: number;
  palette: string[];
  busy: boolean;
  androidPractice: boolean;
  feedback: DialogFeedback;
  capturedFeedback: DialogFeedback;
  onClose: () => void;
  onSaveChord: (chordName: string, advance?: boolean) => Promise<void>;
  onApplyVoicing: (all: boolean) => Promise<void>;
  onToggleBefore: () => Promise<void>;
  onRemoveChord: () => Promise<void>;
  onOpenFingeringAssist: (line: number, index: number, anchor: HTMLElement) => void;
  onAudition: (chord: Chord, shape?: Voicing) => void;
}

export function PaperChordPicker(props: PaperChordPickerProps) {
  const {
    score, picker, pickerForm, existing, shapes, selected, name, setName, before, setBefore,
    setShapeId, applyAllVoicings, setApplyAllVoicings, sameChordCount, palette, busy,
    androidPractice, feedback, capturedFeedback, onClose, onSaveChord, onApplyVoicing,
    onToggleBefore, onRemoveChord, onOpenFingeringAssist, onAudition,
  } = props;
  const nameInputRef = useRef<HTMLInputElement>(null);
  const shouldFocusName = !androidPractice && (picker.index === undefined || !selected);
  useLayoutEffect(() => {
    const input = nameInputRef.current;
    if (!input || !shouldFocusName) return;
    input.focus({ preventScroll: true });
    if (picker.seedMode === "append") {
      const end = input.value.length;
      input.setSelectionRange(end, end);
    } else {
      input.select();
    }
  }, [picker.anchor, picker.line, picker.position, picker.seedMode, shouldFocusName]);
  const line = score.Lines[picker.line];
  if (!line) return null;
  const oppositeOccupied = Boolean(
    existing && line.Chords.some((chord) => chord.Position === existing.Position && chord.BeforeChar !== existing.BeforeChar),
  );
  const primaryAction = resolveChordPickerPrimaryAction({
    existingName: existing?.Name,
    draftName: name,
    hasSelectedVoicing: Boolean(existing && selected),
    selectedShapeId: selected?.id,
    applyAll: applyAllVoicings,
    sameChordCount,
  });
  const canApplyAll = Boolean(
    existing && selected && primaryAction.kind === "voicing" && !selected.id.startsWith("pinned:") && sameChordCount > 1,
  );
  const pickerAsModal = androidPractice || picker.maxHeight < 320 || (typeof window !== "undefined" && window.innerWidth <= 520);
  const pickerTitle = existing ? `${existing.Name} · 和弦与把位` : "插入和弦";

  return createPortal(
    <PaperPickerSurface modal={pickerAsModal} android={androidPractice} label={pickerTitle} busy={busy} close={onClose}>
      <form
        ref={pickerForm}
        data-paper-control
        aria-label="谱面和弦"
        className={androidPractice
          ? "android-paper-form"
          : pickerAsModal
            ? "flex min-h-0 flex-auto flex-col overflow-hidden bg-card"
            : "fixed z-50 flex max-h-[calc(100dvh-16px)] w-[292px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-xl border border-border bg-card text-foreground shadow-xl"}
        style={pickerAsModal ? undefined : { left: picker.x, maxHeight: picker.maxHeight, ...(picker.above ? { bottom: picker.y } : { top: picker.y }) }}
        onSubmit={(event) => {
          event.preventDefault();
          if (primaryAction.kind === "voicing") void onApplyVoicing(primaryAction.all);
          else void onSaveChord(name);
        }}
        onKeyDown={(event) => {
          if (!pickerAsModal && !busy && event.key === "Escape" && !event.nativeEvent.isComposing) onClose();
        }}
      >
        {!pickerAsModal && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
            <h3 className="m-0 truncate text-sm font-semibold">{pickerTitle}</h3>
          </div>
        )}
        <div className={androidPractice ? "android-paper-scroll" : "grid min-h-0 flex-auto gap-2 overflow-y-auto p-3"}>
          {feedback.error && feedback !== capturedFeedback && (
            <p className="m-0 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive" role="alert">
              {feedback.text}
            </p>
          )}
          <Input ref={nameInputRef} autoFocus={shouldFocusName}
            aria-label="谱面和弦名称" placeholder="例如 C、Am7、G/B" disabled={busy || line.IsReferenceLine}
            value={name} onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && event.shiftKey && !event.nativeEvent.isComposing && !busy && !line.IsReferenceLine) {
                event.preventDefault();
                if (primaryAction.kind === "voicing") void onApplyVoicing(primaryAction.all);
                else void onSaveChord(name, true);
              }
            }} />
          {!line.IsReferenceLine && (
            <div className="flex flex-wrap gap-1" role="group" aria-label="本调常用和弦">
              {palette.map((chord) => (
                <Button key={chord} type="button" size="xs" disabled={busy}
                  variant={chord === name ? "default" : "outline"} onClick={() => void onSaveChord(chord)}>
                  {chord}
                </Button>
              ))}
            </div>
          )}
          {existing && picker.index !== undefined && !line.IsReferenceLine && (
            <Button type="button" size="sm" variant="outline" disabled={busy || oppositeOccupied}
              onClick={() => void onToggleBefore()}>
              {oppositeOccupied ? "另一字位已有和弦" : existing.BeforeChar ? "移到字上" : "移到字前"}
            </Button>
          )}
          {existing ? selected ? (
            <>
              <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="选择和弦把位">
                {shapes?.map((shape, index) => (
                  <button key={shape.id} type="button" disabled={busy}
                    autoFocus={!androidPractice && shape.id === selected.id} aria-pressed={shape.id === selected.id}
                    className="grid min-w-0 justify-items-center rounded-md border border-border py-1 text-xs hover:bg-muted aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-accent-foreground [&_svg]:max-w-full"
                    onClick={() => setShapeId(shape.id)}>
                    <span>{shape.family ? `${shape.family} 型` : `指法 ${index + 1}`}{shape.id === selectedVoicing(shapes, existing.ShapeId)?.id ? " · 当前" : ""}</span>
                    <ChordDiagram name={existing.Name} shape={shape} />
                  </button>
                ))}
              </div>
              {picker.index !== undefined && !line.IsReferenceLine && (
                <Button size="sm" type="button" variant="outline" disabled={busy}
                  onClick={() => onOpenFingeringAssist(picker.line, picker.index!, picker.anchor)}>
                  自选或手画指法
                </Button>
              )}
              {primaryAction.kind === "voicing" && (
                <div className="grid gap-1.5">
                  <Button size="sm" type="button" variant="outline" onClick={() => onAudition(existing, selected)}>试听当前把位</Button>
                  {canApplyAll && (
                    <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border/70 bg-secondary/40 px-2.5 py-1.5 text-xs">
                      <input type="checkbox" className="size-3.5 shrink-0 accent-[var(--brand)]"
                        disabled={busy || line.IsReferenceLine} checked={applyAllVoicings}
                        onChange={(event) => setApplyAllVoicings(event.target.checked)} />
                      <span>同步替换全曲同名「{existing.Name}」（共 {sameChordCount} 处）</span>
                    </label>
                  )}
                </div>
              )}
            </>
          ) : !line.IsReferenceLine && picker.index !== undefined ? (
            <Button type="button" variant="outline" size="sm" disabled={busy}
              onClick={() => onOpenFingeringAssist(picker.line, picker.index!, picker.anchor)}>
              补指法图
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">暂无可用指法</p>
          ) : (
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 shrink-0" disabled={busy} checked={before}
                onChange={(event) => setBefore(event.target.checked)} />
              放在字前
            </label>
          )}
        </div>
        <div className={androidPractice ? "android-paper-footer" : "flex shrink-0 flex-wrap items-center justify-end gap-1.5 border-t border-border bg-card px-3 py-2"}>
          {picker.index !== undefined && (
            <Button size="sm" type="button" variant="ghost"
              className={androidPractice ? "android-paper-delete" : "mr-auto text-destructive hover:bg-destructive/10 hover:text-destructive"}
              disabled={busy || line.IsReferenceLine} onClick={() => void onRemoveChord()}>删除</Button>
          )}
          {!androidPractice && <Button size="sm" type="button" variant="outline" disabled={busy} onClick={onClose}>关闭</Button>}
          <Button size="sm" type="submit" title="Enter 确认 · Shift+Enter 确认并移至下一字" disabled={busy || line.IsReferenceLine || !name.trim()}>
            {primaryAction.label}
          </Button>
        </div>
      </form>
    </PaperPickerSurface>,
    document.body,
  );
}
