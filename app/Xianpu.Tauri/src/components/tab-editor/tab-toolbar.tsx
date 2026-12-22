import { type RefObject } from "react";
import { Play, Settings2, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { StudioSelect } from "@/components/studio-select";
import { SCORE_MAX_BPM, SCORE_MIN_BPM } from "@/backing-tempo";
import type { Score } from "@/score";
import { guitarTones, type GuitarTone } from "@/session";
import { tabTitle, type TabBar, type TabSection } from "@/tab";
import { clampPreviewBpm, previewSpeeds } from "./tab-editor-utils";

export function TabToolbar({
  score,
  track,
  measure,
  selectedSection,
  selectedBar,
  barCount,
  busy,
  pending,
  previewing,
  canPreview,
  previewButton,
  previewBpm,
  setPreviewBpm,
  previewSpeed,
  setPreviewSpeed,
  effectiveBpm,
  previewTone,
  onSelectTone,
  countIn,
  setCountIn,
  loopBars,
  markLoop,
  blockOpen,
  onToggleBlock,
  sectionSettingsOpen,
  onToggleSectionSettings,
  onSelectSection,
  onAddSection,
  onAddBar,
  onTogglePreview,
  playhead,
  countInBeat,
  pendingLoopRevision,
  activeLoopRevision,
  nextPreviewSettings,
}: {
  score: Score;
  track?: TabSection;
  measure?: TabBar;
  selectedSection: number;
  selectedBar: number;
  barCount: number;
  busy: boolean;
  pending: boolean;
  previewing: boolean;
  canPreview: boolean;
  previewButton: RefObject<HTMLButtonElement | null>;
  previewBpm: string;
  setPreviewBpm: (value: string) => void;
  previewSpeed: number;
  setPreviewSpeed: (value: number) => void;
  effectiveBpm: number;
  previewTone: GuitarTone;
  onSelectTone: (tone: GuitarTone) => void;
  countIn: boolean;
  setCountIn: (value: boolean) => void;
  loopBars?: [number, number];
  markLoop: () => void;
  blockOpen: boolean;
  onToggleBlock: () => void;
  sectionSettingsOpen: boolean;
  onToggleSectionSettings: () => void;
  onSelectSection: (section: number) => void;
  onAddSection: () => void;
  onAddBar: () => void;
  onTogglePreview: () => void;
  playhead?: { bar: number; column: number };
  countInBeat?: { beat: number; total: number };
  pendingLoopRevision?: number;
  activeLoopRevision: number;
  nextPreviewSettings: boolean;
}) {
  return (
    <div className="tab-inline-bar flex flex-wrap items-center gap-2 border-b border-border pb-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <label htmlFor="tab-section" className="text-xs font-medium text-muted-foreground">谱段</label>
        <NativeSelect id="tab-section" size="sm" value={selectedSection} disabled={busy || !track} onChange={(event) => {
          onSelectSection(Number(event.target.value));
        }}>
          {score.TabSections.map((item, index) => <option key={index} value={index}>{tabTitle(item)}</option>)}
        </NativeSelect>
        <Button id="tab-add-section" type="button" size="sm" variant="outline" disabled={busy} onClick={onAddSection}>＋ 谱段</Button>
        <Button id="tab-add-bar" type="button" size="sm" variant="outline" disabled={busy || !track} onClick={onAddBar}>＋ 小节</Button>
        {track && (
          <Button type="button" size="sm" variant={sectionSettingsOpen ? "secondary" : "outline"}
            aria-expanded={sectionSettingsOpen} onClick={onToggleSectionSettings}>
            <Settings2 className="size-3.5" aria-hidden="true" />谱段设置
          </Button>
        )}
      </div>
      {(track || previewing) && <div className="tab-actions tab-workbench-preview ml-auto items-center" role="group" aria-label="试听控制">
        <Button ref={previewButton} type="button" size="sm" variant={previewing ? "destructive" : "default"}
          disabled={pending || (!previewing && !canPreview)} onClick={onTogglePreview}>
          {previewing ? <Square className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
          {previewing ? (loopBars ? "停止循环" : "停止试听") : (loopBars ? "循环试听" : "试听")}
        </Button>
        <div className="inline-flex items-center gap-1">
          <label htmlFor="tab-preview-bpm" className="text-xs text-muted-foreground">BPM</label>
          <Button type="button" size="xs" variant="outline" className="h-7 w-7 p-0" aria-label="减慢 5 BPM" disabled={pending}
            onClick={() => setPreviewBpm(String(clampPreviewBpm((Number(previewBpm) || 92) - 5)))}>−</Button>
          <Input id="tab-preview-bpm" type="number" className="h-7 w-16 px-1.5 text-center text-xs" min={SCORE_MIN_BPM} max={SCORE_MAX_BPM} step="1"
            value={previewBpm} disabled={pending}
            onChange={(event) => setPreviewBpm(event.target.value)} />
          <Button type="button" size="xs" variant="outline" className="h-7 w-7 p-0" aria-label="加快 5 BPM" disabled={pending}
            onClick={() => setPreviewBpm(String(clampPreviewBpm((Number(previewBpm) || 92) + 5)))}>＋</Button>
        </div>
        <div role="group" aria-label="练习速度" className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-secondary/50 p-0.5">
          {previewSpeeds.map((speed) => <Button key={speed} type="button" size="xs"
            className="h-6 px-2 text-xs"
            variant={previewSpeed === speed ? "secondary" : "ghost"}
            aria-pressed={previewSpeed === speed} disabled={pending}
            onClick={() => setPreviewSpeed(speed)}>{speed === 100 ? "原速" : speed + "%"}</Button>)}
        </div>
        {canPreview && <output className="text-xs tabular-nums text-muted-foreground">{Math.round(effectiveBpm)} BPM</output>}
        <StudioSelect id="tab-preview-tone" label="六线谱试听音色" value={previewTone} disabled={pending}
          options={guitarTones.map(({ value, label }) => [value, label])}
          onChange={(value) => onSelectTone(value as GuitarTone)} />
        <Button type="button" size="sm" variant={countIn ? "secondary" : "outline"} aria-pressed={countIn} disabled={pending}
          title="开始试听时按首个小节的拍号敲一小节预备拍"
          onClick={() => setCountIn(!countIn)}>预备拍</Button>
        <Button type="button" size="sm" variant={loopBars ? "secondary" : "outline"} aria-pressed={!!loopBars} disabled={!measure || busy || previewing}
          title="用当前小节设置 A，换一小节再点设置 B，再次点击清除"
          onClick={markLoop}>{!loopBars ? "A–B 循环" : loopBars[0] === loopBars[1] && selectedBar !== loopBars[0]
            ? "设终点 B" : `循环 ${loopBars[0] + 1}${loopBars[0] !== loopBars[1] ? `–${loopBars[1] + 1}` : ""}`}</Button>
        {track && <Button type="button" size="sm" variant={blockOpen ? "secondary" : "outline"} aria-pressed={blockOpen}
          disabled={busy || barCount < 2} onClick={onToggleBlock}>
          {blockOpen ? "退出小节块" : "小节块"}
        </Button>}
        {previewing && <span className="text-xs font-medium text-primary">{playhead ? `第 ${playhead.bar + 1} 小节`
          : countInBeat ? `预备拍 ${countInBeat.beat}/${countInBeat.total}` : "启动试听…"}</span>}
        {previewing && pendingLoopRevision !== undefined && activeLoopRevision < pendingLoopRevision &&
          <span className="text-xs text-muted-foreground">新速度/音色将在下轮生效</span>}
        {nextPreviewSettings && <span className="text-xs text-muted-foreground">新设置下次试听生效</span>}
      </div>}
    </div>
  );
}
