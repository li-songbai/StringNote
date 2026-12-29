import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StudioDialog, type DialogFeedback } from "@/components/studio-dialog";
import type { PaperLyricDraft, ScoreEditRow } from "@/features/compose";
import type { Score } from "@/score";

export function PaperLyricOverlay({
  score,
  lyric,
  lyricRow,
  androidPractice,
  busy,
  feedback,
  onChangeText,
  onSubmit,
  onCancel,
  onSplit,
  onStepLine,
  onAddAlternate,
}: {
  score: Score;
  lyric: PaperLyricDraft;
  lyricRow: ScoreEditRow;
  androidPractice: boolean;
  busy: boolean;
  feedback: DialogFeedback;
  onChangeText: (text: string) => void;
  onSubmit: () => Promise<boolean>;
  onCancel: () => void;
  onSplit: (selectionStart: number) => Promise<void>;
  onStepLine: (delta: -1 | 1) => Promise<void>;
  onAddAlternate: () => Promise<void>;
}) {
  if (androidPractice) {
    return (
      <StudioDialog
        label={lyric.verse ? `编辑第 ${lyric.verse + 1} 遍叠行歌词` : "编辑本句歌词"}
        editor={{ busy, feedback }}
        close={() => { if (!busy) onCancel(); }}
      >
        <form className="grid gap-3 p-5" onSubmit={async (event) => {
          event.preventDefault();
          if (!busy) await onSubmit();
        }}>
          <Input autoFocus aria-label="原位歌词" value={lyric.text} disabled={busy}
            onChange={(event) => onChangeText(event.target.value)} />
          <div className="studio-dialog-actions">
            {!lyric.verse && (
              <Button size="sm" type="button" variant="outline" className="mr-auto"
                disabled={busy || !lyric.text.trim()} onClick={() => void onAddAlternate()}>＋ 叠行</Button>
            )}
            <Button size="sm" type="button" variant="outline" disabled={busy} onClick={onCancel}>取消</Button>
            <Button size="sm" type="submit" disabled={busy}>保存</Button>
          </div>
        </form>
      </StudioDialog>
    );
  }
  return (
    <form
      key={`${lyric.line}-${lyric.verse ?? 0}`}
      className="paper-lyric-form"
      style={{
        top: `${lyricRow.lyricTop}%`,
        left: `${Math.min(lyricRow.left, 55)}%`,
        right: `${score.ColumnMode === 2 ? lyricRow.right : 5}%`,
      }}
      onSubmit={async (event) => {
        event.preventDefault();
        if (!busy) await onSubmit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !busy) onCancel();
        if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault();
      }}
    >
      <Input
        autoFocus
        aria-label="原位歌词"
        title="Shift+Enter 断句，↑/↓ 切句"
        className="min-w-[140px] flex-1"
        value={lyric.text}
        readOnly={busy}
        onChange={(event) => onChangeText(event.target.value)}
        onKeyDown={async (event) => {
          if (busy || lyric.verse || event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && event.shiftKey) {
            event.preventDefault();
            await onSplit(event.currentTarget.selectionStart ?? lyric.text.length);
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            await onStepLine(event.key === "ArrowUp" ? -1 : 1);
          }
        }}
      />
      <div className="flex shrink-0 items-center gap-1">
        {!lyric.verse && (
          <Button size="sm" type="button" variant="outline" disabled={busy || !lyric.text.trim()}
            onClick={() => void onAddAlternate()}>＋ 叠行</Button>
        )}
        <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={onCancel}>取消</Button>
        <Button size="sm" type="submit" disabled={busy}>保存</Button>
      </div>
    </form>
  );
}
