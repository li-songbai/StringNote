import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import type { Score } from "@/score";
import type { TabEdit } from "@/session";
import { tabArticulation, tabColumnExpression, tabDuration, tabLinkOptions, tabStrumOptions, tabTechniques, type TabBar, type TabNote, type TabSection } from "@/tab";
import { barPatterns, barSettings, options, timeSignatures, type BarPattern } from "./tab-editor-utils";

export function TabInspector({
  inspectorTab,
  setInspectorTab,
  narrowInspectorOpen,
  track,
  measure,
  selectedSection,
  selectedBar,
  selectedColumn,
  columns,
  stringIndex,
  setBar,
  setColumn,
  setString,
  fret,
  setFret,
  note,
  rhythm,
  savedChordMark,
  busy,
  fragment,
  setFragment,
  fragmentBusy,
  canPreview,
  onSetNote,
  onMoveFret,
  onEditTab,
  onApplyBarPattern,
  onPendingPattern,
  onImportFragment,
  onExportFragment,
}: {
  inspectorTab: "note" | "rhythm" | "bar";
  setInspectorTab: (tab: "note" | "rhythm" | "bar") => void;
  narrowInspectorOpen: boolean;
  track: TabSection;
  measure: TabBar;
  selectedSection: number;
  selectedBar: number;
  selectedColumn: number;
  columns: number;
  stringIndex: number;
  setBar: (value: number) => void;
  setColumn: (value: number | ((previous: number) => number)) => void;
  setString: (value: number) => void;
  fret: string;
  setFret: (value: string) => void;
  note?: TabNote;
  rhythm?: TabBar["ColumnMetas"][number];
  savedChordMark: string;
  busy: boolean;
  fragment?: File;
  setFragment: (file?: File) => void;
  fragmentBusy: boolean;
  canPreview: boolean;
  onSetNote: (value: string) => void;
  onMoveFret: (delta: number) => void;
  onEditTab: (edit: TabEdit) => Promise<Score | undefined>;
  onApplyBarPattern: (pattern: BarPattern) => Promise<void>;
  onPendingPattern: (pending: { measure: TabBar; id: BarPattern }) => void;
  onImportFragment: () => void;
  onExportFragment: (midi?: boolean) => void;
}) {
  const [technique, setTechnique] = useState(0);
  const [link, setLink] = useState(0);
  const [graceFret, setGraceFret] = useState("");
  const [graceLink, setGraceLink] = useState(3);
  const [duration, setDuration] = useState(0);
  const [dotted, setDotted] = useState(false);
  const [rest, setRest] = useState(false);
  const [expression, setExpression] = useState(() => tabColumnExpression(undefined));
  const [chordMark, setChordMark] = useState(savedChordMark);
  const [wholeGrid, setWholeGrid] = useState(false);
  const [gridColumns, setGridColumns] = useState<string>();
  const [confirmTrim, setConfirmTrim] = useState(false);
  const [settings, setSettings] = useState(() => barSettings(measure));
  const [ascii, setAscii] = useState("");

  useEffect(() => {
    const articulation = tabArticulation(note);
    setTechnique(articulation.technique);
    setLink(articulation.link);
    setGraceFret(note?.GraceFret?.trim() ?? "");
    setGraceLink(articulation.graceLink);
  }, [note, selectedSection, selectedBar, selectedColumn, stringIndex]);

  useEffect(() => {
    setDuration(tabDuration(rhythm));
    setDotted(rhythm?.Dotted ?? false);
    setRest(rhythm?.IsRest ?? false);
    setExpression(tabColumnExpression(rhythm));
  }, [rhythm, selectedSection, selectedBar, selectedColumn]);

  useEffect(() => setChordMark(savedChordMark), [savedChordMark, selectedSection, selectedBar, selectedColumn]);
  useEffect(() => setSettings(barSettings(measure)), [measure]);
  useEffect(() => { setGridColumns(undefined); setConfirmTrim(false); }, [measure, track, wholeGrid]);

  const currentArticulation = tabArticulation(note);
  const savedGraceFret = note?.GraceFret?.trim() ?? "";
  const pitchedNote = /^\d{1,2}$/.test(note?.Fret.trim() ?? "") && !rhythm?.IsRest;
  const graceText = graceFret.trim();
  const validGrace = !graceText || (pitchedNote && /^\d{1,2}$/.test(graceText) && Number(graceText) <= 36);
  const graceChanged = graceText !== savedGraceFret || (!!graceText && graceLink !== currentArticulation.graceLink);

  const savedExpression = tabColumnExpression(rhythm);
  const expressionChanged = expression.tuplet !== savedExpression.tuplet || expression.strum !== savedExpression.strum ||
    expression.accent !== savedExpression.accent || expression.palmMute !== savedExpression.palmMute ||
    expression.letRing !== savedExpression.letRing;

  const chordMarkChanged = chordMark.trim() !== savedChordMark.trim();
  function saveChordMark() {
    if (!busy && chordMarkChanged) {
      void onEditTab({ kind: "setChordMark", section: selectedSection, bar: selectedBar, column: selectedColumn, text: chordMark });
    }
  }

  const gridValue = gridColumns ?? String(wholeGrid ? (track.ColumnsPerBar || 8) : columns);
  const requestedColumns = Number(gridValue);
  const validGridSize = Number.isInteger(requestedColumns) && requestedColumns >= (wholeGrid ? 4 : 1) && requestedColumns <= 64;
  const trimmedBars = (wholeGrid ? track.Bars : [measure]).filter((bar) =>
    bar.Notes.some((item) => item.Column >= requestedColumns) ||
    bar.ColumnMetas.some((meta) => meta.Column >= requestedColumns) ||
    bar.ChordMarks?.some((mark) => mark.Column >= requestedColumns)).length;

  return (
    <aside aria-label="当前格属性检查器"
      className={`${narrowInspectorOpen ? "grid" : "hidden"} gap-3 rounded-xl border border-border bg-secondary/35 p-3 lg:grid`}>
      <div role="tablist" aria-label="检查器分区" className="grid grid-cols-3 gap-1 rounded-lg bg-secondary p-1">
        {([
          ["note", "音符技巧"],
          ["rhythm", "节奏表情"],
          ["bar", "小节工具"],
        ] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={inspectorTab === key}
            className={`cursor-pointer rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${inspectorTab === key ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"}`}
            onClick={() => setInspectorTab(key)}>
            {label}
          </button>
        ))}
      </div>

      {inspectorTab === "note" && (
        <div className="grid gap-2.5">
          <div className="tab-address">
            <div className="grid gap-1">
              <label htmlFor="tab-column" className="text-xs text-muted-foreground">列</label>
              <NativeSelect id="tab-column" size="sm" value={selectedColumn} disabled={busy}
                onChange={(event) => setColumn(Number(event.target.value))}>{options(columns)}</NativeSelect>
            </div>
            <div className="grid gap-1">
              <label htmlFor="tab-string" className="text-xs text-muted-foreground">弦</label>
              <NativeSelect id="tab-string" size="sm" value={stringIndex} disabled={busy}
                onChange={(event) => setString(Number(event.target.value))}>{options(6, " 弦")}</NativeSelect>
            </div>
          </div>
          <div className="grid gap-1">
            <label htmlFor="tab-fret" className="text-xs text-muted-foreground">品位（0–36，x 闷音）</label>
            <div className="flex gap-1.5">
              <Input id="tab-fret" className="h-8 text-xs" value={fret} disabled={busy} placeholder="0–36，x 为闷音"
                onChange={(event) => setFret(event.target.value)} />
              <Button type="submit" size="sm" disabled={busy}>写入</Button>
              <Button id="tab-erase" type="button" size="sm" variant="outline" disabled={busy || !note}
                onClick={() => onSetNote("")}>清除</Button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Button type="button" size="xs" variant="outline" disabled={busy || !note || stringIndex === 0}
              onClick={() => onMoveFret(-1)}>同音换高弦</Button>
            <Button type="button" size="xs" variant="outline" disabled={busy || !note || stringIndex === 5}
              onClick={() => onMoveFret(1)}>同音换低弦</Button>
          </div>
          {note ? (
            <div className="grid gap-2 border-t border-border pt-2.5">
              <div className="grid gap-1">
                <label htmlFor="tab-technique" className="text-xs text-muted-foreground">演奏技巧</label>
                <NativeSelect id="tab-technique" size="sm" value={technique} disabled={busy}
                  onChange={(event) => setTechnique(Number(event.target.value))}>
                  {tabTechniques.map((label, value) => <option key={value} value={value}>{label || "无"}</option>)}
                </NativeSelect>
              </div>
              <div className="grid gap-1">
                <label htmlFor="tab-link" className="text-xs text-muted-foreground">连到同弦下一音</label>
                <NativeSelect id="tab-link" size="sm" value={link} disabled={busy}
                  onChange={(event) => setLink(Number(event.target.value))}>
                  {tabLinkOptions.map((label, value) => <option key={value} value={value}>{label || "无"}</option>)}
                </NativeSelect>
              </div>
              {(pitchedNote || savedGraceFret) && (
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="tab-grace-fret">
                    装饰音品位
                    <Input id="tab-grace-fret" className="h-8 text-xs" inputMode="numeric" placeholder="留空移除" value={graceFret}
                      disabled={busy} aria-invalid={!validGrace} onChange={(event) => setGraceFret(event.target.value)} />
                  </label>
                  <label className="grid gap-1 text-xs text-muted-foreground" htmlFor="tab-grace-link">
                    装饰音接入
                    <NativeSelect id="tab-grace-link" size="sm" value={graceLink} disabled={busy || !graceText || !validGrace}
                      onChange={(event) => setGraceLink(Number(event.target.value))}>
                      <option value={3}>滑入 S</option>
                      <option value={1}>击入 H</option>
                      <option value={2}>勾入 P</option>
                      <option value={4}>连线</option>
                    </NativeSelect>
                  </label>
                </div>
              )}
              <Button type="button" size="sm" variant="outline" disabled={busy || !validGrace ||
                (technique === currentArticulation.technique && link === currentArticulation.link && !graceChanged)}
                onClick={() => {
                  void onEditTab({
                    kind: "setArticulation", section: selectedSection, bar: selectedBar, column: selectedColumn, stringIndex,
                    technique: technique === currentArticulation.technique ? undefined : technique,
                    link: link === currentArticulation.link ? undefined : link,
                    grace: graceChanged ? { fret: graceText, link: graceLink } : undefined,
                  });
                }}>保存演奏标记</Button>
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-border px-2.5 py-2 text-xs text-muted-foreground">
              选中或录入音符后，可在此设置推弦、揉弦、击勾滑与装饰音。
            </p>
          )}
          <div className="grid gap-1 border-t border-border pt-2.5">
            <label htmlFor="tab-chord-mark" className="text-xs text-muted-foreground">本列和弦标记</label>
            <div className="flex gap-1.5">
              <Input id="tab-chord-mark" className="h-8 min-w-0 flex-1 text-xs" value={chordMark} disabled={busy}
                placeholder="如 C、Am7，留空移除" maxLength={32}
                onChange={(event) => setChordMark(event.target.value)} onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    saveChordMark();
                  }
                }} />
              <Button type="button" size="sm" variant="outline" disabled={busy || !chordMarkChanged} onClick={saveChordMark}>保存</Button>
            </div>
          </div>
        </div>
      )}

      {inspectorTab === "rhythm" && (
        <div className="grid gap-2.5">
          <div className="grid gap-1">
            <label htmlFor="tab-duration" className="text-xs text-muted-foreground">本列时值</label>
            <NativeSelect id="tab-duration" size="sm" value={duration} disabled={busy}
              onChange={(event) => setDuration(Number(event.target.value))}>
              <option value={0}>自动</option>
              <option value={1}>全音符</option>
              <option value={2}>二分音符</option>
              {[4, 8, 16, 32, 64].map((value) => <option key={value} value={value}>{value} 分音符</option>)}
            </NativeSelect>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <label className="check text-xs"><Input type="checkbox" className="h-4 w-4" checked={dotted} disabled={busy}
              onChange={(event) => setDotted(event.target.checked)} />附点</label>
            <label className="check text-xs"><Input type="checkbox" className="h-4 w-4" checked={rest} disabled={busy}
              onChange={(event) => setRest(event.target.checked)} />休止（清空本列）</label>
          </div>
          <div className="grid gap-1">
            <label htmlFor="tab-tuplet" className="text-xs text-muted-foreground">本列连音组</label>
            <NativeSelect id="tab-tuplet" size="sm" value={expression.tuplet} disabled={busy}
              onChange={(event) => setExpression({ ...expression, tuplet: Number(event.target.value) })}>
              <option value={0}>无连音组</option>
              {[2, 3, 4, 5, 6, 7].map((value) => <option key={value} value={value}>{value} 连音</option>)}
            </NativeSelect>
          </div>
          <div className="grid gap-1">
            <label htmlFor="tab-strum" className="text-xs text-muted-foreground">本列扫弦与琶音</label>
            <NativeSelect id="tab-strum" size="sm" value={expression.strum} disabled={busy || rest}
              onChange={(event) => setExpression({ ...expression, strum: Number(event.target.value) })}>
              {tabStrumOptions.map((label, value) => <option key={value} value={value}>{label}</option>)}
            </NativeSelect>
          </div>
          <div className="grid gap-1.5 border-t border-border pt-2">
            <label className="check text-xs"><Input type="checkbox" className="h-4 w-4" checked={expression.accent} disabled={busy || rest}
              onChange={(event) => setExpression({ ...expression, accent: event.target.checked })} />重音</label>
            <label className="check text-xs"><Input type="checkbox" className="h-4 w-4" checked={expression.palmMute} disabled={busy || rest}
              onChange={(event) => setExpression({ ...expression, palmMute: event.target.checked })} />掌根闷音 P.M.</label>
            <label className="check text-xs"><Input type="checkbox" className="h-4 w-4" checked={expression.letRing} disabled={busy || rest}
              onChange={(event) => setExpression({ ...expression, letRing: event.target.checked })} />延响 let ring</label>
          </div>
          <Button type="button" size="sm" disabled={busy}
            onClick={() => void onEditTab({
              kind: "setRhythm", section: selectedSection, bar: selectedBar, column: selectedColumn,
              duration, dotted, rest, expression: expressionChanged ? expression : undefined,
            })}>保存本列节奏</Button>
        </div>
      )}

      {inspectorTab === "bar" && (
        <div className="grid gap-2.5 text-xs">
          <div className="grid gap-1.5">
            <label htmlFor="tab-grid-size" className="text-muted-foreground">网格格数</label>
            <div className="flex flex-wrap gap-1.5">
              <NativeSelect size="sm" aria-label="网格调整范围" value={wholeGrid ? "section" : "bar"} disabled={busy}
                onChange={(event) => setWholeGrid(event.target.value === "section")}>
                <option value="bar">当前小节</option><option value="section">整个谱段</option>
              </NativeSelect>
              <Input id="tab-grid-size" type="number" min={wholeGrid ? 4 : 1} max={64} className="h-8 w-16 text-xs"
                value={gridValue} disabled={busy} onChange={(event) => {
                  setGridColumns(event.target.value); setConfirmTrim(false);
                }} />
              <Button type="button" size="sm" variant="outline" disabled={busy || !validGridSize} onClick={async () => {
                if (trimmedBars && !confirmTrim) { setConfirmTrim(true); return; }
                if (await onEditTab({ kind: "resizeGrid", section: selectedSection, bar: wholeGrid ? undefined : selectedBar, columns: requestedColumns })) {
                  setColumn((position) => Math.min(position, requestedColumns - 1));
                }
              }}>{confirmTrim ? "确认裁切" : "应用"}</Button>
            </div>
            {confirmTrim && <p className="text-xs text-muted-foreground" role="status">
              {trimmedBars} 个小节超出新格数的内容将被移除（可撤销）。
            </p>}
          </div>
          <div className="grid grid-cols-2 gap-1.5 border-t border-border pt-2">
            <label className="grid gap-1 text-muted-foreground" htmlFor="tab-marker">
              小节标记
              <Input id="tab-marker" className="h-8 text-xs" value={settings.marker} disabled={busy}
                onChange={(event) => setSettings({ ...settings, marker: event.target.value })} />
            </label>
            <label className="grid gap-1 text-muted-foreground" htmlFor="tab-meter">
              小节拍号
              <Input id="tab-meter" className="h-8 text-xs" list="tab-meter-presets" value={settings.timeSignature} disabled={busy} placeholder="沿用段拍号"
                onChange={(event) => setSettings({ ...settings, timeSignature: event.target.value })} />
            </label>
            <datalist id="tab-meter-presets">
              {timeSignatures.map((signature) => <option key={signature} value={signature} />)}
            </datalist>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="xs" variant="outline" disabled={busy}
              onClick={() => void onEditTab({ kind: "configureBar", section: selectedSection, bar: selectedBar, settings })}>
              保存小节属性
            </Button>
            {settings.timeSignature && (
              <Button type="button" size="xs" variant="ghost" disabled={busy}
                onClick={() => setSettings({ ...settings, timeSignature: "" })}>沿用段拍号</Button>
            )}
          </div>
          <div id="tab-pattern-options" className="grid gap-1.5 border-t border-border pt-2">
            <span className="font-medium text-foreground">小节节奏模板</span>
            <div className="flex flex-wrap gap-1.5">
              {barPatterns.map(({ id, label }) => <Button key={id} type="button" size="xs" variant="outline"
                disabled={busy} onClick={() => measure.Notes.length || measure.ColumnMetas.length
                  ? onPendingPattern({ measure, id }) : void onApplyBarPattern(id)}>{label}</Button>)}
            </div>
          </div>
          <div className="grid gap-1.5 border-t border-border pt-2">
            <label htmlFor="tab-ascii" className="font-medium text-foreground">导入 ASCII 文本谱</label>
            <Textarea id="tab-ascii" className="min-h-20 font-mono text-xs"
              placeholder="e|---0---|"
              value={ascii} disabled={busy} onChange={(event) => setAscii(event.target.value)} />
            <Button className="justify-self-start" type="button" size="xs" variant="outline" disabled={busy || !ascii.trim()}
              onClick={async () => {
                if (await onEditTab({ kind: "importAscii", section: selectedSection, text: ascii })) {
                  setAscii(""); setBar(0); setColumn(0); setString(0);
                }
              }}>导入并替换本谱段</Button>
          </div>
          <div className="grid gap-1.5 border-t border-border pt-2">
            <span className="font-medium text-foreground">六线谱片段导入与导出</span>
            <Input id="tab-fragment-file" type="file" className="h-8 text-xs" aria-label="选择六线谱片段" accept=".json,application/json" disabled={busy || fragmentBusy}
              onChange={(event) => {
                setFragment(event.currentTarget.files?.[0]);
                event.currentTarget.value = "";
              }} />
            {fragment && <span className="truncate text-xs text-muted-foreground">{fragment.name}</span>}
            <div className="flex flex-wrap gap-1.5">
              <Button type="button" size="xs" variant="outline" disabled={busy || fragmentBusy || !fragment}
                onClick={onImportFragment}>导入片段</Button>
              <Button type="button" size="xs" variant="outline" disabled={busy || fragmentBusy}
                onClick={() => onExportFragment()}>导出片段</Button>
              <Button type="button" size="xs" variant="outline" disabled={busy || !canPreview}
                onClick={() => onExportFragment(true)}>导出 MIDI</Button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
