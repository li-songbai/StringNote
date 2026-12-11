import { useEffect, useMemo, useRef, useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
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

  const step = drill[current];

  return (
    <div className="grid gap-3 md:grid-cols-[280px_minmax(0,1fr)]" aria-label="指板练功房">
      {/* Left 39-Preset Directory (09-daily-gym-drill.png) */}
      <Card className="flex max-h-[520px] flex-col overflow-hidden p-0">
        <div className="border-b border-zinc-100 bg-[#EEF6F1]/70 px-3 py-2.5 text-xs">
          <div className="font-semibold text-[#236B46]">⚡ 连续打卡 {stats.streak} 天 · 今日 {stats.todaySessions} 次</div>
          <div className="mt-0.5 text-[11px] text-zinc-500">
            累计 {Math.max(0, Math.round(stats.todaySeconds / 60))} 分钟
            {stats.bestBpm > 0 ? ` · 本课最高 ${stats.bestBpm} BPM` : ""}
          </div>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-2.5">
          {groups.map((group) => (
            <div key={group}>
              <div className="px-2 pb-1 text-[11px] font-semibold text-zinc-400">{group}</div>
              <div className="grid gap-0.5">
                {drillPresets.filter((entry) => entry.group === group).map((entry) => {
                  const active = entry.id === preset.id;
                  const idx = drillPresets.indexOf(entry) + 1;
                  return (
                    <button key={entry.id} type="button" disabled={running}
                      onClick={() => { setId(entry.id); setBpm(entry.bpm); }}
                      className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition ${
                        active ? "bg-[#EEF6F1] font-semibold text-[#236B46]" : "text-zinc-700 hover:bg-zinc-50"
                      }`}>
                      <span className="inline-flex h-5 w-6 shrink-0 items-center justify-center rounded bg-zinc-100 text-[10px] font-semibold text-zinc-500">
                        {String(idx).padStart(2, "0")}
                      </span>
                      <span className="truncate">{entry.title}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* Right Drill Stage */}
      <Card className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-zinc-100 pb-3">
          <div>
            <h3 className="m-0 text-base font-bold text-zinc-900">{preset.title}</h3>
            <p className="mt-1 text-xs text-zinc-500">{preset.tip}</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" size="sm" variant="outline" disabled={running}
              onClick={() => setWorkbookIds((prev) => prev.includes(preset.id) ? prev : [...prev, preset.id])}>
              {workbookIds.includes(preset.id) ? "✓ 已入练习册" : "+ 加入练习册"}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={exporting || !workbookIds.length}
              onClick={() => void exportWorkbookPdf()}>
              {exporting ? "生成中..." : `练习册 PDF (${workbookIds.length})`}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={!drill.length || !validBpm}
              onClick={() => save(drillScore(preset, root, tuning, bpm, drill))}>插入曲库 TAB</Button>
          </div>
        </div>

        {/* Transport & BPM Controls */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200/80 bg-zinc-50 p-3">
          <Button type="button" disabled={!running && (!validBpm || !drill.length)}
            className="rounded-full bg-zinc-900 px-5 text-white hover:bg-zinc-800"
            onClick={() => running ? stop() : void start()}>
            {running ? "■ 停止跟练" : "▶ 开始跟练"}
          </Button>
          <div className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white px-2 py-0.5">
            <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" disabled={running || bpm <= 30}
              onClick={() => setBpm((v) => Math.max(30, v - 5))}>-</Button>
            <Input type="number" min={30} max={240} step={1} value={Number.isNaN(bpm) ? "" : bpm} disabled={running}
              className="h-6 w-14 border-0 p-0 text-center text-xs font-semibold shadow-none"
              onChange={(event) => setBpm(event.target.valueAsNumber)} />
            <span className="text-[11px] text-zinc-400">BPM</span>
            <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0" disabled={running || bpm >= 240}
              onClick={() => setBpm((v) => Math.min(240, v + 5))}>+</Button>
          </div>
          <label className="inline-flex items-center gap-1.5 text-xs text-zinc-600">
            <Input type="checkbox" checked={loop} disabled={running} onChange={(event) => setLoop(event.target.checked)} />循环跟练
          </label>
          {workbookIds.length > 0 && (
            <Button type="button" size="sm" variant="ghost" className="ml-auto text-xs text-zinc-400" disabled={exporting}
              onClick={() => setWorkbookIds([])}>清空练习册</Button>
          )}
        </div>

        {/* Live Progress HUD */}
        <div className="rounded-xl border border-[#C5E0CF] bg-[#EEF6F1]/60 p-4 text-center">
          {running ? (
            <output className="text-sm font-semibold text-[#236B46]">
              {!step
                ? "预备拍 1 · 2 · 3 · 4 …"
                : `第 ${Math.floor(current / (4 * preset.subdivision)) + 1} 小节 · ${step.key === undefined ? "" : pitchNames[step.key] + " 调 · "}${step.notes.map((note) => noteName(note.midi)).join(" / ")}`}
            </output>
          ) : (
            <div className="text-xs text-zinc-600">
              当前生成 <strong>{Math.ceil(drill.length / (4 * preset.subdivision))}</strong> 小节 · 细分 <strong>1/{preset.subdivision * 4}</strong> · 建议速度 <strong>{preset.bpm} BPM</strong>
              {stats.recentBpms.length > 0 && (
                <div className="mt-1 text-[11px] text-[#236B46]">近期速度成长：{stats.recentBpms.join(" → ")} BPM</div>
              )}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
