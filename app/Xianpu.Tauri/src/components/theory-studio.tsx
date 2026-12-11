import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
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

export function TheoryStudio({ close, message, saveDrill }: { close: () => void; message: Message; saveDrill: (score: Score) => void }) {
  const [tuningId, setTuning] = useState<Tuning>("standard");
  const [root, setRoot] = useState(0);
  const [scale, setScale] = useState<ScaleId>("major");
  const [layer, setLayer] = useState<Layer>("scale");
  const [positionId, setPositionId] = useState("");
  const [degree, showDegree] = useState(true);
  const [selected, setSelected] = useState<{ string: number; fret: number; seq: number }>();
  const [chord, setChord] = useState("C");
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [shapeIndex, setShapeIndex] = useState(0);
  const [picked, setPicked] = useState<Shape>(Array(6).fill(null));
  const [identified, setIdentified] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [panel, setPanel] = useState<Panel>("none");
  const [drillStep, setDrillStep] = useState<DrillStep | null>(null);
  const [grooveShape, setGrooveShape] = useState<Shape | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const tuning = guitarTunings[tuningId].midi;
  const positions = layer === "caged" ? cagedPositions(root, scale, tuning)
    : layer === "3nps" ? threeNotePositions(root, scale, tuning) : [];
  const active = positions.find((position) => position.id === positionId) ?? positions[0];
  const allowed = scalePitches(root, scale);
  const activeShape = grooveShape ?? (layer === "chord" ? shapes[shapeIndex] : layer === "identify" ? picked : undefined);
  const togglePanel = (target: Panel) => {
    setDrillStep(null);
    setGrooveShape(null);
    setPanel((prev) => prev === target ? "none" : target);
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
    let active = true;
    setShapes([]);
    setShapeIndex(0);
    setLoading(true);
    const timer = window.setTimeout(() => {
      void invoke<Shape[]>("theory_chord_shapes", { name: chord, tuning })
        .then((result) => { if (active) setShapes(result); })
        .catch((error) => { if (active) message(String(error), true); })
        .finally(() => { if (active) setLoading(false); });
    }, 140);
    return () => { active = false; window.clearTimeout(timer); };
  }, [layer, chord, tuning, message]);

  useEffect(() => {
    if (layer !== "identify") return;
    let active = true;
    setIdentified([]);
    const notes = picked.flatMap((fret, string) => fret === null ? [] : [tuning[string] + fret]);
    void invoke<string[]>("theory_identify_chord", { notes })
      .then((result) => { if (active) setIdentified(result); })
      .catch((error) => { if (active) message(String(error), true); });
    return () => { active = false; };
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

  return <section className="theory-studio" aria-label="乐理指板">
    <div className="theory-controls">
      <label>调弦 <NativeSelect value={tuningId} onChange={(event) => {
        setTuning(event.target.value as Tuning); setPositionId(""); setSelected(undefined);
      }}>{Object.entries(guitarTunings).map(([id, value]) => <option key={id} value={id}>{value.label}</option>)}</NativeSelect></label>
      <label>主音 <NativeSelect value={root} onChange={(event) => { setRoot(Number(event.target.value)); setPositionId(""); }}>
        {pitchNames.map((name, index) => <option key={name} value={index}>{name}</option>)}</NativeSelect></label>
      <label>音阶 <NativeSelect value={scale} onChange={(event) => { setScale(event.target.value as ScaleId); setPositionId(""); }}>
        {Object.entries(scales).map(([id, value]) => <option key={id} value={id}>{value.label}</option>)}</NativeSelect></label>
      <label>指板图层 <NativeSelect value={layer} onChange={(event) => { setLayer(event.target.value as Layer); setPositionId(""); }}>
        <option value="scale">全指板音阶</option><option value="caged">CAGED 把位</option><option value="3nps">每弦三音</option>
        <option value="chord">查和弦指法</option><option value="identify">点弦识和弦</option>
      </NativeSelect></label>
      {positions.length > 0 && <label>把位 <NativeSelect value={active?.id} onChange={(event) => setPositionId(event.target.value)}>
        {positions.map((position) => <option key={position.id} value={position.id}>{position.label}</option>)}
      </NativeSelect></label>}
      <Button type="button" variant="outline" aria-pressed={degree} onClick={() => showDegree(!degree)}>显示音级</Button>
      <Button type="button" variant="outline" onClick={() => void audition([...scales[scale].intervals, 12].map((step) => 48 + root + step))}>试听音阶</Button>
      <Button type="button" variant="outline" aria-expanded={panel === "drill"} onClick={() => togglePanel("drill")}>指板练功</Button>
      <Button type="button" variant="outline" aria-expanded={panel === "groove"} onClick={() => togglePanel("groove")}>和弦律动</Button>
      <Button type="button" variant="outline" aria-expanded={panel === "ear"} onClick={() => togglePanel("ear")}>五阶练耳</Button>
      <Button type="button" variant="outline" aria-expanded={panel === "lessons"} onClick={() => togglePanel("lessons")}>28 节乐理课</Button>
      <Button type="button" variant="ghost" onClick={close}>关闭</Button>
    </div>
    {layer === "chord" && <div className="theory-controls">
      <label>和弦<Input value={chord} maxLength={24} placeholder="如 Cmaj7 或 G/B" onChange={(event) => setChord(event.target.value)} /></label>
      {shapes.length > 0 && <label>指法 <NativeSelect value={shapeIndex} onChange={(event) => setShapeIndex(Number(event.target.value))}>
        {shapes.map((shape, index) => <option key={index} value={index}>{shape.map((fret) => fret ?? "×").join(" · ")}</option>)}
      </NativeSelect></label>}
      {!shapes.length && <span role="status">{loading ? "正在计算指法" : "该和弦当前没有可用指法"}</span>}
    </div>}
    {layer === "identify" && <div className="theory-controls">
      <span role="status">{identified.length ? identified.join(" / ") : "每弦可选一个音，重复点选可取消"}</span>
      <Button type="button" variant="outline" onClick={() => setPicked(Array(6).fill(null))}>清除选弦</Button>
    </div>}
    {activeShape?.some((fret) => fret !== null) && <div>
      <Button type="button" variant="outline" onClick={() => void audition(activeShape.flatMap((fret, string) =>
        fret === null ? [] : [tuning[string] + fret]), 0.035)}>试听和弦</Button>
    </div>}
    {(layer === "caged" || layer === "3nps") && !active && <p>当前调弦与品位范围没有完整把位。</p>}
    {layer === "3nps" && scales[scale].intervals.length !== 7 && <p>每弦三音使用对应的七声音阶。</p>}
    <div className="fretboard-scroll">
      <div className="theory-fretboard" aria-label="六弦指板">
        <span />
        {fretNumbers.map((fret) => <span className="theory-fret-number" key={fret}>{fret}</span>)}
        {[...tuning].reverse().map((open, index) => {
          const string = 5 - index;
          return <div className="theory-string" key={string}>
            <span className="theory-string-name">{noteName(open)}</span>
            {fretNumbers.map((fret) => {
              const midi = open + fret;
              const visible = activeShape ? activeShape[string] === fret
                : layer === "chord" ? false : active ? active.frets[string].includes(fret) : allowed.has(pitchClass(midi));
              const tonic = visible && pitchClass(midi) === root;
              const playing = drillStep?.notes.some((note) => note.string === string && note.fret === fret);
              return <button type="button" className="theory-cell" key={fret}
                aria-label={`${index + 1} 弦 ${fret} 品 ${noteName(midi)}`}
                aria-pressed={layer === "identify" ? visible : selected?.string === string && selected.fret === fret}
                data-scale={visible || undefined} data-tonic={tonic || undefined} data-open={fret === 0 || undefined}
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
    {panel === "drill" && <TheoryDrill root={root} tuning={tuning} position={active?.id ?? ""} onStep={setDrillStep} save={saveDrill} message={message} />}
    {panel === "groove" && <TheoryGroove root={root} minor={scales[scale].minor} tuning={tuning} onShape={setGrooveShape} save={saveDrill} message={message} />}
    {panel === "ear" && <EarTrainer root={root} minor={scales[scale].minor} message={message} onApplyKey={applyDetectedKey} />}
    {panel === "lessons" && <TheoryLessons tuning={tuning} lastClick={selected} onSync={syncFromLesson} />}
  </section>;
}
