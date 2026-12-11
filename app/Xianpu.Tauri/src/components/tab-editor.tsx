import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { Score } from "@/score";
import type { Message, TabBarSettings, TabEdit } from "@/session";
import { tabArticulation, tabColumns, tabDuration, tabKind, tabLinkOptions, tabTechniques, tabTitle } from "@/tab";
import type { TabBar } from "@/tab";

const options = (length: number, suffix = "") => Array.from({ length }, (_, index) =>
  <option key={index} value={index}>{index + 1}{suffix}</option>);

function barSettings(bar?: TabBar): TabBarSettings {
  return {
    marker: bar?.Marker ?? "", timeSignature: bar?.TimeSignature ?? "",
    repeatStart: bar?.RepeatStart ?? false, repeatEnd: bar?.RepeatEnd ?? false,
    repeatCount: Math.max(2, Math.min(16, bar?.RepeatCount ?? 2)),
    alternateEnding: Math.max(0, Math.min(2, bar?.AlternateEnding ?? 0)),
  };
}

export function TabEditor({ score, busy, editTab, startPreview, stopPreview, message }: {
  score: Score;
  busy: boolean;
  editTab: (edit: TabEdit) => Promise<Score | undefined>;
  startPreview: (section: number, bpm: number, tone: "steel" | "nylon" | "electric") => Promise<true | undefined>;
  stopPreview: () => Promise<true | undefined>;
  message: Message;
}) {
  const [section, setSection] = useState(0);
  const [bar, setBar] = useState(0);
  const [column, setColumn] = useState(0);
  const [stringIndex, setString] = useState(0);
  const [fret, setFret] = useState("");
  const [technique, setTechnique] = useState(0);
  const [link, setLink] = useState(0);
  const [duration, setDuration] = useState(0);
  const [dotted, setDotted] = useState(false);
  const [rest, setRest] = useState(false);
  const [title, setTitle] = useState("");
  const [placement, setPlacement] = useState<ReturnType<typeof tabKind>>("outro");
  const [afterLine, setAfterLine] = useState(-1);
  const [previewing, setPreviewing] = useState(false);
  const [previewBpm, setPreviewBpm] = useState(String(score.Bpm && score.Bpm >= 24 && score.Bpm <= 240 ? score.Bpm : 80));
  const [previewTone, setPreviewTone] = useState<"steel" | "nylon" | "electric">("steel");
  const [settings, setSettings] = useState(() => barSettings());
  const selectedSection = Math.min(section, score.TabSections.length - 1);
  const track = score.TabSections[selectedSection];
  const selectedBar = Math.min(bar, (track?.Bars.length ?? 0) - 1);
  const measure = track?.Bars[selectedBar];
  useEffect(() => setSettings(barSettings(measure)), [measure]);
  const columns = measure && track ? tabColumns(track, measure) : 0;
  const selectedColumn = Math.min(column, columns - 1);
  const note = measure?.Notes.slice().reverse().find((item) =>
    item.Column === selectedColumn && item.StringIndex === stringIndex);
  const rhythm = measure?.ColumnMetas.slice().reverse().find((item) => item.Column === selectedColumn);
  const currentArticulation = tabArticulation(note);
  useEffect(() => {
    if (!previewing) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const finished = await invoke<boolean>("tab_preview_finished");
        if (cancelled) return;
        if (finished) setPreviewing(false);
        else timer = setTimeout(poll, 200);
      } catch (error) {
        if (cancelled) return;
        setPreviewing(false);
        message(String(error), true);
      }
    }
    timer = setTimeout(poll, 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [previewing, message]);
  useEffect(() => {
    setFret(note?.Fret ?? "");
    const articulation = tabArticulation(note);
    setTechnique(articulation.technique);
    setLink(articulation.link);
  }, [note, selectedSection, selectedBar, selectedColumn, stringIndex]);
  useEffect(() => {
    setDuration(tabDuration(rhythm));
    setDotted(rhythm?.Dotted ?? false);
    setRest(rhythm?.IsRest ?? false);
  }, [rhythm, selectedSection, selectedBar, selectedColumn]);
  useEffect(() => {
    setTitle(track?.Title ?? "");
    setPlacement(track ? tabKind(track) : "outro");
    const anchor = track?.InsertAfterLineIndex ?? -1;
    setAfterLine(anchor >= 0 && anchor < score.Lines.length ? anchor : -1);
  }, [track, selectedSection, score.Lines.length]);

  const setNote = (value: string) => {
    if (measure) void editTab({
      kind: "setFret", section: selectedSection, bar: selectedBar, column: selectedColumn, stringIndex, fret: value,
    });
  };

  return (
    <Card id="tab-editor" className="panel">
      <h2>六线谱</h2>
      <label htmlFor="tab-section">谱段</label>
      <NativeSelect id="tab-section" value={selectedSection} disabled={busy || !track} onChange={(event) => {
        setSection(Number(event.target.value)); setBar(0); setColumn(0); setString(0);
      }}>
        {score.TabSections.map((item, index) => <option key={index} value={index}>{tabTitle(item)}</option>)}
      </NativeSelect>
      <div className="tab-actions">
        <Button id="tab-add-section" type="button" variant="outline" disabled={busy} onClick={async () => {
          const edited = await editTab({ kind: "addSection" });
          if (edited) { setSection(edited.TabSections.length - 1); setBar(0); setColumn(0); setString(0); }
        }}>新增谱段</Button>
        <Button id="tab-add-bar" type="button" variant="outline" disabled={busy || !track} onClick={async () => {
          const edited = await editTab({ kind: "addBar", section: selectedSection });
          if (edited) { setBar(edited.TabSections[selectedSection].Bars.length - 1); setColumn(0); setString(0); }
        }}>新增小节</Button>
      </div>
      {(track || previewing) && <div className="tab-actions items-center">
        <label htmlFor="tab-preview-bpm">试听 BPM</label>
        <Input id="tab-preview-bpm" type="number" className="w-20" min="24" max="240" step="1"
          value={previewBpm} disabled={busy || previewing}
          onChange={(event) => setPreviewBpm(event.target.value)} />
        <label htmlFor="tab-preview-tone">音色</label>
        <select id="tab-preview-tone" className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={previewTone} disabled={busy || previewing}
          onChange={(event) => setPreviewTone(event.target.value as "steel" | "nylon" | "electric")}>
          <option value="steel">钢弦木吉他</option>
          <option value="nylon">尼龙古典</option>
          <option value="electric">电吉他清音</option>
        </select>
        <Button type="button" variant="outline" disabled={busy || (!previewing &&
          (!track?.Bars.length || !Number.isInteger(Number(previewBpm)) || Number(previewBpm) < 24 || Number(previewBpm) > 240))}
          onClick={async () => {
            if (previewing) {
              if (await stopPreview()) setPreviewing(false);
            } else if (await startPreview(selectedSection, Number(previewBpm), previewTone)) setPreviewing(true);
          }}>{previewing ? "停止试听" : "试听谱段"}</Button>
      </div>}
      {track && <form onSubmit={(event) => {
        event.preventDefault();
        void editTab({
          kind: "configureSection", section: selectedSection, title,
          placement: placement === "interlude" ? { kind: placement, afterLine } : { kind: placement },
        });
      }}>
        <label htmlFor="tab-title">谱段名称</label>
        <Input id="tab-title" value={title} onChange={(event) => setTitle(event.target.value)} disabled={busy} />
        <label htmlFor="tab-placement">谱段位置</label>
        <NativeSelect id="tab-placement" value={placement} disabled={busy} onChange={(event) => {
          const value = event.target.value;
          if (value === "intro" || value === "interlude" || value === "outro") setPlacement(value);
        }}>
          <option value="intro">前奏</option>
          <option value="interlude" disabled={!score.Lines.length}>间奏</option>
          <option value="outro">尾奏</option>
        </NativeSelect>
        {placement === "interlude" && <>
          <label htmlFor="tab-anchor">插在歌词行之后</label>
          <NativeSelect id="tab-anchor" value={afterLine} disabled={busy}
            onChange={(event) => setAfterLine(Number(event.target.value))}>
            <option value={-1} disabled>请选择歌词行</option>
            {score.Lines.map((line, index) => <option key={index} value={index}>
              {index + 1} · {line.Text || line.PartTitle || "空行"}
            </option>)}
          </NativeSelect>
        </>}
        <div className="tab-actions">
          <Button type="submit" variant="outline" disabled={busy || (placement === "interlude" && afterLine < 0)}>
            保存谱段
          </Button>
          <Button type="button" variant="outline" disabled={busy}
            onClick={() => void editTab({ kind: "removeSection", section: selectedSection })}>删除谱段</Button>
        </div>
      </form>}
      {measure && <form id="tab-form" onSubmit={(event) => { event.preventDefault(); setNote(fret); }}>
        <label htmlFor="tab-bar">小节</label>
        <NativeSelect id="tab-bar" value={selectedBar} disabled={busy}
          onChange={(event) => { setBar(Number(event.target.value)); setColumn(0); setString(0); }}>
          {options(track.Bars.length)}
        </NativeSelect>
        <div className="tab-actions">
          <Button type="button" variant="outline" disabled={busy} onClick={async () => {
            const edited = await editTab({ kind: "insertBar", section: selectedSection, afterBar: selectedBar });
            if (edited) { setBar(selectedBar + 1); setColumn(0); }
          }}>后插小节</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={async () => {
            const edited = await editTab({ kind: "duplicateBar", section: selectedSection, bar: selectedBar });
            if (edited) { setBar(selectedBar + 1); setColumn(0); }
          }}>复制本节</Button>
          <Button type="button" variant="outline" disabled={busy || track.Bars.length <= 1} onClick={async () => {
            const edited = await editTab({ kind: "removeBar", section: selectedSection, bar: selectedBar });
            if (edited) { setBar(Math.min(selectedBar, edited.TabSections[selectedSection].Bars.length - 1)); setColumn(0); }
          }}>删除本节</Button>
        </div>
        <details>
          <summary className="cursor-pointer">小节属性</summary>
          <div className="mt-2 grid gap-2">
            <label htmlFor="tab-marker">小节标记</label>
            <Input id="tab-marker" value={settings.marker} disabled={busy}
              onChange={(event) => setSettings({ ...settings, marker: event.target.value })} />
            <label htmlFor="tab-meter">拍号</label>
            <Input id="tab-meter" value={settings.timeSignature} disabled={busy} placeholder="留空沿用拍号"
              onChange={(event) => setSettings({ ...settings, timeSignature: event.target.value })} />
            <label className="check"><Input type="checkbox" checked={settings.repeatStart} disabled={busy}
              onChange={(event) => setSettings({ ...settings, repeatStart: event.target.checked })} />反复起点</label>
            <label className="check"><Input type="checkbox" checked={settings.repeatEnd} disabled={busy}
              onChange={(event) => setSettings({ ...settings, repeatEnd: event.target.checked })} />反复终点</label>
            <label htmlFor="tab-repeat-count">反复次数</label>
            <NativeSelect id="tab-repeat-count" value={settings.repeatCount} disabled={busy || !settings.repeatEnd}
              onChange={(event) => setSettings({ ...settings, repeatCount: Number(event.target.value) })}>
              {Array.from({ length: 15 }, (_, index) => index + 2).map((count) => <option key={count} value={count}>{count}</option>)}
            </NativeSelect>
            <label htmlFor="tab-alternate-ending">反复房号</label>
            <NativeSelect id="tab-alternate-ending" value={settings.alternateEnding} disabled={busy}
              onChange={(event) => setSettings({ ...settings, alternateEnding: Number(event.target.value) })}>
              <option value={0}>无</option><option value={1}>一房</option><option value={2}>二房</option>
            </NativeSelect>
            <Button type="button" variant="outline" disabled={busy}
              onClick={() => void editTab({ kind: "configureBar", section: selectedSection, bar: selectedBar, settings })}>
              保存小节属性
            </Button>
          </div>
        </details>
        <div className="tab-address">
          <div>
            <label htmlFor="tab-column">列</label>
            <NativeSelect id="tab-column" value={selectedColumn} disabled={busy}
              onChange={(event) => setColumn(Number(event.target.value))}>{options(columns)}</NativeSelect>
          </div>
          <div>
            <label htmlFor="tab-string">弦</label>
            <NativeSelect id="tab-string" value={stringIndex} disabled={busy}
              onChange={(event) => setString(Number(event.target.value))}>{options(6, " 弦")}</NativeSelect>
          </div>
        </div>
        <label htmlFor="tab-fret">品位</label>
        <Input id="tab-fret" value={fret} disabled={busy} placeholder="0–36，x 为闷音"
          onChange={(event) => setFret(event.target.value)} />
        <div className="tab-actions">
          <Button type="submit" disabled={busy}>写入音符</Button>
          <Button id="tab-erase" type="button" variant="outline" disabled={busy || !note}
            onClick={() => setNote("")}>删除音符</Button>
        </div>
        {note && <>
          <label htmlFor="tab-technique">演奏技巧</label>
          <NativeSelect id="tab-technique" value={technique} disabled={busy}
            onChange={(event) => setTechnique(Number(event.target.value))}>
            {tabTechniques.map((label, value) => <option key={value} value={value}>{label || "无"}</option>)}
          </NativeSelect>
          <label htmlFor="tab-link">连到同弦下一音</label>
          <NativeSelect id="tab-link" value={link} disabled={busy}
            onChange={(event) => setLink(Number(event.target.value))}>
            {tabLinkOptions.map((label, value) => <option key={value} value={value}>{label || "无"}</option>)}
          </NativeSelect>
          <Button type="button" variant="outline" disabled={busy ||
            (technique === currentArticulation.technique && link === currentArticulation.link)}
            onClick={() => {
              void editTab({
                kind: "setArticulation", section: selectedSection, bar: selectedBar, column: selectedColumn, stringIndex,
                technique: technique === currentArticulation.technique ? undefined : technique,
                link: link === currentArticulation.link ? undefined : link,
              });
            }}>保存演奏标记</Button>
        </>}
        <label htmlFor="tab-duration">本列时值</label>
        <NativeSelect id="tab-duration" value={duration} disabled={busy}
          onChange={(event) => setDuration(Number(event.target.value))}>
          <option value={0}>自动</option>
          <option value={1}>全音符</option>
          <option value={2}>二分音符</option>
          {[4, 8, 16, 32, 64].map((value) => <option key={value} value={value}>{value} 分音符</option>)}
        </NativeSelect>
        <label className="check"><Input type="checkbox" checked={dotted} disabled={busy}
          onChange={(event) => setDotted(event.target.checked)} />附点</label>
        <label className="check"><Input type="checkbox" checked={rest} disabled={busy}
          onChange={(event) => setRest(event.target.checked)} />休止（清除本列音符）</label>
        <Button type="button" variant="outline" disabled={busy}
          onClick={() => void editTab({
            kind: "setRhythm", section: selectedSection, bar: selectedBar, column: selectedColumn,
            duration, dotted, rest,
          })}>保存本列节奏</Button>
      </form>}
    </Card>
  );
}
