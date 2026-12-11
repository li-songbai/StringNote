import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { cagedPositions, degreeLabel, MAX_FRET, pitchClass, pitchNames, scalePitches, scales, threeNotePositions, type ScaleId } from "@/theory";
import { guitarTunings, midiFrequency, noteName } from "@/tunings";
import type { Message } from "@/session";
import type { Score } from "@/score";
import { TheoryDrill } from "@/components/theory-drill";
import { TheoryGroove } from "@/components/theory-groove";
import { EarTrainer } from "@/components/ear-trainer";
import { TheoryLessons, type LessonSync } from "@/components/theory-lessons";
import type { DrillStep } from "@/theory-drill";

type Tuning = keyof typeof guitarTunings;
type Layer = "scale" | "caged" | "3nps" | "chord" | "identify";
type Panel = "none" | "drill" | "groove" | "ear" | "lessons";
type Shape = (number | null)[];
const fretNumbers = Array.from({ length: MAX_FRET + 1 }, (_, index) => index);
const fretMarkers = new Set([3, 5, 7, 9, 12, 15, 17]);

export function TheoryStudio({
  close,
  message,
  saveDrill,
  mode = "theory",
  initialPanel = "lessons",
}: {
  close: () => void;
  message: Message;
  saveDrill: (score: Score) => void;
  mode?: "drill" | "theory";
  initialPanel?: Panel;
}) {
  const [tuningId, setTuning] = useState<Tuning>("standard");
  const [root, setRoot] = useState(0);
  const [scale, setScale] = useState<ScaleId>("major");
  const [layer, setLayer] = useState<Layer>("scale");
  const [positionId, setPositionId] = useState("");
  const [degree, showDegree] = useState(true);
  const [wood, setWood] = useState<"maple" | "rosewood">("maple");
  const [selected, setSelected] = useState<{ string: number; fret: number; seq: number }>();
  const [chord, setChord] = useState("C");
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [shapeIndex, setShapeIndex] = useState(0);
  const [picked, setPicked] = useState<Shape>(Array(6).fill(null));
  const [identified, setIdentified] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [panel, setPanel] = useState<Panel>(initialPanel);
  const [drillStep, setDrillStep] = useState<DrillStep | null>(null);
  const [grooveShape, setGrooveShape] = useState<Shape | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const tuning = guitarTunings[tuningId].midi;
  const positions = layer === "caged" ? cagedPositions(root, scale, tuning)
    : layer === "3nps" ? threeNotePositions(root, scale, tuning) : [];
  const active = positions.find((position) => position.id === positionId) ?? positions[0];
  const allowed = scalePitches(root, scale);
  const activeShape = grooveShape ?? (layer === "chord" ? shapes[shapeIndex] : layer === "identify" ? picked : undefined);

  const selectPanel = (target: Panel) => {
    setDrillStep(null);
    setGrooveShape(null);
    setPanel(target);
  };

  const syncFromLesson = useCallback((sync: LessonSync) => {
    setRoot(sync.root);
    setScale(sync.scale);
    if (sync.chord) {
      setLayer("chord");
      setChord(sync.chord);
    } else if (sync.threeNps) {
      setLayer("3nps");
    } else if (sync.caged) {
      setLayer("caged");
    } else {
      setLayer("scale");
    }
    setPositionId("");
  }, []);

  const applyDetectedKey = useCallback((detectedRoot: number, detectedMinor: boolean) => {
    setRoot(detectedRoot);
    setScale(detectedMinor ? "natural_minor" : "major");
    setPositionId("");
  }, []);

  useEffect(() => {
    if (layer !== "chord") return;
    let mounted = true;
    setShapes([]);
    setShapeIndex(0);
    setLoading(true);
    const timer = window.setTimeout(() => {
      void invoke<Shape[]>("theory_chord_shapes", { name: chord, tuning })
        .then((result) => { if (mounted) setShapes(result); })
        .catch((error) => { if (mounted) message(String(error), true); })
        .finally(() => { if (mounted) setLoading(false); });
    }, 140);
    return () => { mounted = false; window.clearTimeout(timer); };
  }, [layer, chord, tuning, message]);

  useEffect(() => {
    if (layer !== "identify") return;
    let mounted = true;
    setIdentified([]);
    const notes = picked.flatMap((fret, string) => fret === null ? [] : [tuning[string] + fret]);
    void invoke<string[]>("theory_identify_chord", { notes })
      .then((result) => { if (mounted) setIdentified(result); })
      .catch((error) => { if (mounted) message(String(error), true); });
    return () => { mounted = false; };
  }, [layer, picked, tuning, message]);

  useEffect(() => () => {
    const context = audio.current;
    audio.current = null;
    if (context) void context.close().catch(() => {});
  }, []);

  async function audition(midi: number[], interval = 0.23) {
    try {
      const context = audio.current ?? new AudioContext();
      audio.current = context;
      await context.resume();
      if (audio.current !== context) return;
      midi.forEach((note, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const time = context.currentTime + 0.015 + index * interval;
        oscillator.type = "triangle";
        oscillator.frequency.value = midiFrequency(note, 440);
        gain.gain.setValueAtTime(0.001, time);
        gain.gain.exponentialRampToValueAtTime(0.15, time + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.32);
        oscillator.connect(gain).connect(context.destination);
        oscillator.start(time);
        oscillator.stop(time + 0.33);
      });
    } catch (error) {
      message(`指板试听失败：${String(error)}`, true);
    }
  }

  const tabs: { id: Panel; label: string }[] = mode === "drill"
    ? [
      { id: "drill", label: "⚡ 指板练功房 (39)" },
      { id: "ear", label: "👂 五阶练耳训练" },
    ]
    : [
      { id: "lessons", label: "📖 28 节乐理课" },
      { id: "groove", label: "🎛 进行与 16 套律动" },
      { id: "ear", label: "🎧 真歌定调与练耳" },
      { id: "none", label: "🎸 自由和弦与指板" },
    ];

  return (
    <section className="mx-auto flex w-full max-w-[1220px] flex-col gap-3" aria-label="乐理与练功工作区">
      {/* Top Fretboard Card (09-daily-gym-drill.png & 12-theory-caged-lessons.png) */}
      <Card className="grid gap-2.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="m-0 text-base font-bold text-zinc-900">
              {pitchNames[root]} · {scales[scale].label}
            </h2>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-500">
              <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full bg-orange-500" />根音 1</span>
              <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full bg-violet-600" />三音 3/♭3</span>
              <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full bg-[#236B46]" />五音 5</span>
              <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full border border-zinc-400 bg-white" />音阶音</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-100 p-0.5">
              <button type="button" onClick={() => setWood("maple")}
                className={`h-6 cursor-pointer rounded-md px-2.5 text-xs ${wood === "maple" ? "bg-white font-semibold text-zinc-900 shadow-xs" : "text-zinc-500"}`}>枫木</button>
              <button type="button" onClick={() => setWood("rosewood")}
                className={`h-6 cursor-pointer rounded-md px-2.5 text-xs ${wood === "rosewood" ? "bg-white font-semibold text-zinc-900 shadow-xs" : "text-zinc-500"}`}>玫瑰木</button>
            </div>
            <Button type="button" size="sm" variant="outline" className="h-7 text-xs"
              onClick={() => void audition([...scales[scale].intervals, 12].map((step) => 48 + root + step))}>▶ 播指型</Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 text-xs text-zinc-500" onClick={close}>返回谱面</Button>
          </div>
        </div>

        {/* 0-17 Fretboard */}
        <div className="fretboard-scroll rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2">
          <div className="theory-fretboard" data-wood={wood} aria-label="六弦指板">
            <span />
            {fretNumbers.map((fret) => (
              <span className="theory-fret-number text-[11px] font-medium" key={fret}>
                {fret}{fretMarkers.has(fret) ? (fret === 12 ? " ••" : " •") : ""}
              </span>
            ))}
            {[...tuning].reverse().map((open, index) => {
              const string = 5 - index;
              return <div className="theory-string" key={string}>
                <span className="theory-string-name text-xs font-semibold">{noteName(open)}</span>
                {fretNumbers.map((fret) => {
                  const midi = open + fret;
                  const visible = activeShape ? activeShape[string] === fret
                    : layer === "chord" ? false : active ? active.frets[string].includes(fret) : allowed.has(pitchClass(midi));
                  const semi = pitchClass(midi - (drillStep?.key ?? root));
                  const role = !visible ? undefined : semi === 0 ? "root" : (semi === 3 || semi === 4) ? "third" : semi === 7 ? "fifth" : "scale";
                  const playing = drillStep?.notes.some((note) => note.string === string && note.fret === fret);
                  return <button type="button" className="theory-cell" key={fret}
                    aria-label={`${index + 1} 弦 ${fret} 品 ${noteName(midi)}`}
                    aria-pressed={layer === "identify" ? visible : selected?.string === string && selected.fret === fret}
                    data-scale={visible || undefined} data-role={role} data-open={fret === 0 || undefined}
                    data-practice={playing || undefined}
                    onClick={() => {
                      if (layer === "identify") setPicked((previous) => previous.map((value, row) => row === string ? value === fret ? null : fret : value));
                      else setSelected((prev) => ({ string, fret, seq: (prev?.seq ?? 0) + 1 }));
                      void audition([midi]);
                    }}>
                    {(visible || playing) && <span>{degree && !activeShape ? degreeLabel(midi, drillStep?.key ?? root) : pitchNames[pitchClass(midi)]}</span>}
                  </button>;
                })}
              </div>;
            })}
          </div>
        </div>

        {/* Fretboard Controls Row */}
        <div className="theory-controls">
          <label>调号 <NativeSelect value={root} onChange={(event) => { setRoot(Number(event.target.value)); setPositionId(""); }}>
            {pitchNames.map((name, index) => <option key={name} value={index}>{name}</option>)}</NativeSelect></label>
          <label>音阶 <NativeSelect value={scale} onChange={(event) => { setScale(event.target.value as ScaleId); setPositionId(""); }}>
            {Object.entries(scales).map(([id, value]) => <option key={id} value={id}>{value.label}</option>)}</NativeSelect></label>
          <label>图层 <NativeSelect value={layer} onChange={(event) => { setLayer(event.target.value as Layer); setPositionId(""); }}>
            <option value="scale">全指板音阶</option><option value="caged">CAGED 把位</option><option value="3nps">每弦三音 (3NPS)</option>
            <option value="chord">查和弦指法</option><option value="identify">点弦识和弦</option>
          </NativeSelect></label>
          {positions.length > 0 && <label>把位 <NativeSelect value={active?.id} onChange={(event) => setPositionId(event.target.value)}>
            {positions.map((position) => <option key={position.id} value={position.id}>{position.label}</option>)}
          </NativeSelect></label>}
          <label>调弦 <NativeSelect value={tuningId} onChange={(event) => {
            setTuning(event.target.value as Tuning); setPositionId(""); setSelected(undefined);
          }}>{Object.entries(guitarTunings).map(([id, value]) => <option key={id} value={id}>{value.label}</option>)}</NativeSelect></label>
          <Button type="button" size="sm" variant={degree ? "secondary" : "outline"} className="h-7 text-xs"
            onClick={() => showDegree(!degree)}>{degree ? "音级显示" : "音名显示"}</Button>
        </div>

        {/* Chord Lookup / Identify Sub-bar */}
        {layer === "chord" && <div className="theory-controls border-t border-zinc-100 pt-2">
          <label>和弦 <Input className="h-8 w-36" value={chord} maxLength={24} placeholder="如 Cmaj7 或 G/B" onChange={(event) => setChord(event.target.value)} /></label>
          {shapes.length > 0 && <label>指法 <NativeSelect value={shapeIndex} onChange={(event) => setShapeIndex(Number(event.target.value))}>
            {shapes.map((shape, index) => <option key={index} value={index}>{shape.map((fret) => fret ?? "×").join(" · ")}</option>)}
          </NativeSelect></label>}
          {activeShape?.some((fret) => fret !== null) && (
            <Button type="button" size="sm" variant="outline" onClick={() => void audition(activeShape.flatMap((fret, string) =>
              fret === null ? [] : [tuning[string] + fret]), 0.035)}>试听和弦</Button>
          )}
          {!shapes.length && <span role="status" className="text-xs text-zinc-500">{loading ? "正在计算指法..." : "该和弦当前没有可用指法"}</span>}
        </div>}
        {layer === "identify" && <div className="theory-controls border-t border-zinc-100 pt-2">
          <span role="status" className="text-xs font-medium text-zinc-700">{identified.length ? `识别候选：${identified.join(" / ")}` : "在上方指板每弦点选一个音，自动识别和弦"}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => setPicked(Array(6).fill(null))}>清除选弦</Button>
          {activeShape?.some((fret) => fret !== null) && (
            <Button type="button" size="sm" variant="outline" onClick={() => void audition(activeShape.flatMap((fret, string) =>
              fret === null ? [] : [tuning[string] + fret]), 0.035)}>试听和弦</Button>
          )}
        </div>}
      </Card>

      {/* Sub-Studio Underline Tab Bar */}
      <div className="flex items-center gap-1 border-b border-zinc-200 px-1">
        {tabs.map((tab) => {
          const activeTab = panel === tab.id;
          return (
            <button key={tab.id} type="button" onClick={() => selectPanel(tab.id)}
              className={`cursor-pointer border-b-2 px-3.5 py-2 text-xs transition ${
                activeTab
                  ? "border-zinc-900 font-semibold text-zinc-900"
                  : "border-transparent font-medium text-zinc-500 hover:text-zinc-800"
              }`}>
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Active Sub-Studio Content */}
      {panel === "drill" && <TheoryDrill root={root} tuning={tuning} position={active?.id ?? ""} onStep={setDrillStep} save={saveDrill} message={message} />}
      {panel === "groove" && <Card className="p-4"><TheoryGroove root={root} minor={scales[scale].minor} tuning={tuning} onShape={setGrooveShape} save={saveDrill} message={message} /></Card>}
      {panel === "ear" && <Card className="p-4"><EarTrainer root={root} minor={scales[scale].minor} message={message} onApplyKey={applyDetectedKey} /></Card>}
      {panel === "lessons" && <TheoryLessons tuning={tuning} lastClick={selected} onSync={syncFromLesson} />}
    </section>
  );
}
