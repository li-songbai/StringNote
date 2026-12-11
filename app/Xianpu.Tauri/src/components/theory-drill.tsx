import { useEffect, useMemo, useRef, useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { drillPresets, drillScore, generateDrill, type DrillStep } from "@/theory-drill";
import { appendDrillSession, buildWorkbookScore, drillStats, loadDrillLog, type DrillRecord } from "@/theory-drill-log";
import { layoutScore, type Score } from "@/score";
import { renderPdf } from "@/print";
import { midiFrequency, noteName } from "@/tunings";
import { pitchNames } from "@/theory";
import type { Message } from "@/session";

type Running = { audio: AudioContext; interval?: number; startedAt: number; presetId: string; title: string; bpm: number };
const groups = [...new Set(drillPresets.map((preset) => preset.group))];

export function TheoryDrill({ root, tuning, position, onStep, save, message }: {
  root: number; tuning: number[]; position: string; onStep: (step: DrillStep | null) => void;
  save: (score: Score) => void; message: Message;
}) {
  const [id, setId] = useState(drillPresets[0].id);
  const preset = drillPresets.find((entry) => entry.id === id) ?? drillPresets[0];
  const [bpm, setBpm] = useState(preset.bpm);
  const [loop, setLoop] = useState(true);
  const [running, setRunning] = useState(false);
  const [current, setCurrent] = useState(-1);
  const [records, setRecords] = useState<DrillRecord[]>(() => loadDrillLog());
  const [workbookIds, setWorkbookIds] = useState<string[]>([drillPresets[0].id]);
  const [exporting, setExporting] = useState(false);
  const player = useRef<Running | null>(null);
  const drill = useMemo(() => generateDrill(preset, root, tuning, position), [preset, root, tuning, position]);
  const stats = useMemo(() => drillStats(records, preset.id), [records, preset.id]);
  const validBpm = Number.isInteger(bpm) && bpm >= 30 && bpm <= 240;

  function stop() {
    const active = player.current;
    player.current = null;
    if (active) {
      window.clearInterval(active.interval);
      void active.audio.close().catch(() => {});
      const elapsedSec = (Date.now() - active.startedAt) / 1000;
      if (elapsedSec >= 8) {
        setRecords((previous) => appendDrillSession(previous, active.presetId, active.title, active.bpm, elapsedSec));
      }
    }
    setRunning(false);
    setCurrent(-1);
    onStep(null);
  }

  useEffect(() => {
    setRunning(false);
    setCurrent(-1);
    return () => {
      const active = player.current;
      player.current = null;
      if (active) {
        window.clearInterval(active.interval);
        void active.audio.close().catch(() => {});
      }
      onStep(null);
    };
  }, [drill, onStep]);

  async function start() {
    if (!validBpm || !drill.length) return;
    let active: Running | undefined;
    try {
      const audio = new AudioContext();
      active = { audio, startedAt: Date.now(), presetId: preset.id, title: preset.title, bpm };
      player.current = active;
      setRunning(true);
      await audio.resume();
      if (player.current !== active) return;
      const dt = 60 / bpm / preset.subdivision;
      const countIn = 4 * preset.subdivision;
      const origin = audio.currentTime + 0.06;
      let scheduled = 0;
      function sound(midi: number, time: number, volume: number, length: number, slideTo?: number) {
        const oscillator = audio.createOscillator();
        const gain = audio.createGain();
        oscillator.type = "triangle";
        oscillator.frequency.setValueAtTime(midiFrequency(midi, 440), time);
        if (slideTo !== undefined) {
          oscillator.frequency.setValueAtTime(midiFrequency(midi, 440), time + length * 0.48);
          oscillator.frequency.exponentialRampToValueAtTime(midiFrequency(slideTo, 440), time + length * 0.95);
        }
        gain.gain.setValueAtTime(0.001, time);
        gain.gain.exponentialRampToValueAtTime(volume, time + 0.005);
        gain.gain.exponentialRampToValueAtTime(0.001, time + length);
        oscillator.connect(gain).connect(audio.destination);
        oscillator.start(time);
        oscillator.stop(time + length + 0.005);
      }
      active.interval = window.setInterval(() => {
        const elapsed = Math.floor((audio.currentTime - origin) / dt);
        if (!loop && elapsed >= countIn + drill.length) { stop(); return; }
        const visible = elapsed >= countIn ? (elapsed - countIn) % drill.length : -1;
        setCurrent(visible);
        onStep(drill[visible] ?? null);
        scheduled = Math.max(scheduled, elapsed + 1);
        while (origin + scheduled * dt <= audio.currentTime + 0.14 && (loop || scheduled < countIn + drill.length)) {
          const time = origin + scheduled * dt;
          if (scheduled < countIn) {
            if (scheduled % preset.subdivision === 0) sound(scheduled === 0 ? 88 : 81, time, 0.15, 0.045);
          } else {
            const index = (scheduled - countIn) % drill.length;
            const step = drill[index];
            const next = drill[index + 1];
            if (step.beat) sound(index % (4 * preset.subdivision) === 0 ? 88 : 81, time, 0.08, 0.045);
            for (const note of step.notes) {
              const target = step.slide ? next?.notes.find((item) => item.string === note.string)?.midi : undefined;
              sound(note.midi, time, step.accent ? 0.14 : 0.09, dt * 0.92, target);
            }
          }
          scheduled++;
        }
      }, 25);
    } catch (error) {
      if (active && player.current !== active) return;
      stop();
      message(`练功试听失败：${String(error)}`, true);
    }
  }

  const step = drill[current];
  return <section className="theory-drill" aria-label="指板练功房">
    <div className="theory-controls">
      <label>练习曲目 <NativeSelect value={id} disabled={running} onChange={(event) => {
        const next = drillPresets.find((entry) => entry.id === event.target.value);
        if (next) { setId(next.id); setBpm(next.bpm); }
      }}>
        {groups.map((group) => <optgroup key={group} label={group}>
          {drillPresets.filter((entry) => entry.group === group).map((entry) =>
            <option key={entry.id} value={entry.id}>{entry.title}</option>)}
        </optgroup>)}
      </NativeSelect></label>
      <label>BPM<Input type="number" min={30} max={240} step={1} value={Number.isNaN(bpm) ? "" : bpm} disabled={running}
        onChange={(event) => setBpm(event.target.valueAsNumber)} /></label>
      <label><Input type="checkbox" checked={loop} disabled={running} onChange={(event) => setLoop(event.target.checked)} />循环跟练</label>
      <Button type="button" disabled={!running && (!validBpm || !drill.length)} onClick={() => running ? stop() : void start()}>
        {running ? "停止跟练" : "开始跟练"}
      </Button>
      <Button type="button" variant="outline" disabled={!drill.length || !validBpm}
        onClick={() => save(drillScore(preset, root, tuning, bpm, drill))}>存为六线谱</Button>
      <Button type="button" variant="outline" disabled={running}
        onClick={() => setWorkbookIds((prev) => prev.includes(preset.id) ? prev : [...prev, preset.id])}>
        {workbookIds.includes(preset.id) ? "已加入练习册" : "加入练习册"}
      </Button>
      <Button type="button" variant="outline" disabled={exporting || !workbookIds.length}
        onClick={() => void exportWorkbookPdf()}>
        {exporting ? "生成中..." : `导出练习册 PDF (${workbookIds.length})`}
      </Button>
    </div>
    <p>{preset.tip}</p>
    <div className="theory-controls">
      <span role="status">
        今日打卡：{stats.todaySessions} 次 · {Math.max(0, Math.round(stats.todaySeconds / 60))} 分钟 · 连续 {stats.streak} 天
        {stats.bestBpm > 0 ? ` · 本课最高 ${stats.bestBpm} BPM (${stats.recentBpms.join(" → ")})` : ""}
      </span>
      {workbookIds.length > 0 && <Button type="button" variant="ghost" disabled={exporting}
        onClick={() => setWorkbookIds([])}>清空练习册</Button>}
    </div>
    {running && <output>{!step ? "预备拍" : `第 ${Math.floor(current / (4 * preset.subdivision)) + 1} 小节 · ${step.key === undefined ? "" : pitchNames[step.key] + " · "}${step.notes.map((note) => noteName(note.midi)).join(" / ")}`}</output>}
  </section>;

  async function exportWorkbookPdf() {
    if (!workbookIds.length || exporting) return;
    setExporting(true);
    try {
      const score = buildWorkbookScore(workbookIds, root, tuning, position, { [preset.id]: bpm });
      const path = await saveDialog({
        title: "导出指板练功练习册 (A4 PDF)",
        defaultPath: `${score.Title}.pdf`,
        filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
      });
      if (!path) return;
      const layout = layoutScore(document.createElement("canvas"), score);
      const pdf = await renderPdf(layout, (page) => message(`正在渲染练习册第 ${page}/${layout.pages.length} 页...`));
      await writeFile(path, pdf);
      message(`已导出 ${workbookIds.length} 课练习册（共 ${layout.pages.length} 页）。`);
    } catch (error) {
      message(`练习册导出失败：${String(error)}`, true);
    } finally {
      setExporting(false);
    }
  }
}
