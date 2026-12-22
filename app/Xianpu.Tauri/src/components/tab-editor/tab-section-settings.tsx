import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { Score } from "@/score";
import type { TabEdit } from "@/session";
import { tabKind, tabTitle, type TabSection } from "@/tab";
import { guitarTunings, noteName } from "@/tunings";

export function TabSectionSettings({
  score,
  track,
  selectedSection,
  tuning,
  tuningPreset,
  title,
  setTitle,
  showStems,
  setShowStems,
  busy,
  onSaveSection,
  onRemoveSection,
  onClose,
}: {
  score: Score;
  track: TabSection;
  selectedSection: number;
  tuning: number[];
  tuningPreset: string;
  title: string;
  setTitle: (value: string) => void;
  showStems: boolean;
  setShowStems: (value: boolean) => void;
  busy: boolean;
  onSaveSection: (edit: Extract<TabEdit, { kind: "configureSection" }>) => void;
  onRemoveSection: () => Promise<boolean>;
  onClose: () => void;
}) {
  const [sectionMeter, setSectionMeter] = useState("4/4");
  const [tuningChoice, setTuningChoice] = useState<string>();
  const [placement, setPlacement] = useState<ReturnType<typeof tabKind>>("outro");
  const [afterLine, setAfterLine] = useState(-1);
  const [deleteSection, setDeleteSection] = useState<TabSection>();

  useEffect(() => {
    setSectionMeter(track.TimeSignature?.trim() || "4/4");
    setTuningChoice(undefined);
    setPlacement(tabKind(track));
    const anchor = track.InsertAfterLineIndex ?? -1;
    setAfterLine(anchor >= 0 && anchor < score.Lines.length ? anchor : -1);
  }, [track, selectedSection, score.Lines.length]);

  return (
    <form className="grid gap-3 rounded-xl border border-border bg-secondary/45 p-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="谱段设置" onSubmit={(event) => {
      event.preventDefault();
      onSaveSection({
        kind: "configureSection",
        section: selectedSection,
        title,
        placement: placement === "interlude" ? { kind: placement, afterLine } : { kind: placement },
        timeSignature: sectionMeter !== (track.TimeSignature?.trim() || "4/4") ? sectionMeter : undefined,
        showRhythmStems: showStems !== (track.ShowRhythmStems !== false) ? showStems : undefined,
        openStringMidi: tuningChoice && tuningChoice !== tuningPreset
          ? guitarTunings[tuningChoice as keyof typeof guitarTunings]?.midi : undefined,
      });
    }}>
      <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="tab-title">
        谱段名称
        <Input id="tab-title" className="h-8 text-xs" value={title} onChange={(event) => setTitle(event.target.value)} disabled={busy} />
      </label>
      <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="tab-section-meter">
        谱段拍号
        <Input id="tab-section-meter" className="h-8 text-xs" value={sectionMeter} disabled={busy} placeholder="例如 4/4 或 6/8"
          onChange={(event) => setSectionMeter(event.target.value)} />
      </label>
      <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="tab-section-tuning">
        谱段调弦
        <NativeSelect id="tab-section-tuning" size="sm" value={tuningChoice ?? tuningPreset} disabled={busy}
          onChange={(event) => setTuningChoice(event.target.value)}>
          {tuningPreset === "custom" && <option value="custom">原谱调弦（{tuning.map(noteName).join(" ")}）</option>}
          {Object.entries(guitarTunings).map(([key, info]) => <option key={key} value={key}>{info.label}</option>)}
        </NativeSelect>
      </label>
      <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="tab-placement">
        谱段位置
        <NativeSelect id="tab-placement" size="sm" value={placement} disabled={busy} onChange={(event) => {
          const value = event.target.value;
          if (value === "intro" || value === "interlude" || value === "outro") setPlacement(value);
        }}>
          <option value="intro">前奏</option>
          <option value="interlude" disabled={!score.Lines.length}>间奏</option>
          <option value="outro">尾奏</option>
        </NativeSelect>
      </label>
      {placement === "interlude" && (
        <label className="grid gap-1 text-xs text-muted-foreground sm:col-span-2" htmlFor="tab-anchor">
          插在歌词行之后
          <NativeSelect id="tab-anchor" size="sm" value={afterLine} disabled={busy}
            onChange={(event) => setAfterLine(Number(event.target.value))}>
            <option value={-1} disabled>请选择歌词行</option>
            {score.Lines.map((line, index) => <option key={index} value={index}>
              {index + 1} · {line.Text || line.PartTitle || "空行"}
            </option>)}
          </NativeSelect>
        </label>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2 lg:col-span-4">
        <label className="check text-xs"><Input type="checkbox" className="h-4 w-4" checked={showStems} disabled={busy}
          onChange={(event) => setShowStems(event.target.checked)} />显示节奏符干</label>
        <div className="tab-actions">
          <Button type="submit" size="sm" disabled={busy || (placement === "interlude" && afterLine < 0)}>
            保存谱段
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={busy}
            onClick={() => setDeleteSection(track)}>删除谱段</Button>
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>收起</Button>
        </div>
      </div>
      {deleteSection === track && <div className="tab-actions studio-dialog-warning items-center sm:col-span-2 lg:col-span-4" role="group" aria-label="确认删除谱段">
        <span>删除「{tabTitle(track)}」？</span>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setDeleteSection(undefined)}>取消</Button>
        <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={async () => {
          if (await onRemoveSection()) {
            setDeleteSection(undefined);
            onClose();
          }
        }}>确认删除</Button>
      </div>}
    </form>
  );
}
