import { webAudioOutput } from "@/web-audio-output";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ArrowLeft, AudioLines, BookOpen, Bookmark, ChevronsDownUp, ChevronsUpDown, Clock3, Grid2X2, Guitar, Headphones, ListMusic, Play, RefreshCw, Sparkles, Volume2, VolumeX, Zap } from "lucide-react";
import { initializeDrillProgress, useDrillProgress } from "@/drill-progress-store";
import { drillStats } from "@/theory-drill-log";
import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/toggle";
import { Card } from "@/components/ui/card";
import { StudioSelect } from "@/components/studio-select";
import { cagedPositionBands, cagedPositions, degreeLabel, MAX_FRET, pitchClass, pitchNames, scalePitches, scales, threeNotePositions, type ScaleId } from "@/theory";
import { guitarTunings, midiFrequency, noteName } from "@/tunings";
import type { Message } from "@/session";
import type { Score } from "@/score";
import { TheoryDrill } from "@/components/theory-drill";
import { TheoryGroove } from "@/components/theory-groove";
import type { ComponentProps } from "react";
import type { ProgressionStep, scoreGrooveProgression } from "@/theory-groove";
import { EarTrainer } from "@/components/ear-trainer";
import { RealSongDeck } from "@/components/real-song-deck";
import type { DeckBridge, DeckKeyChoice } from "@/real-song-deck";
import { TheoryLessons, type LessonSync } from "@/components/theory-lessons";
import type { DrillPositionBounds, DrillStep } from "@/theory-drill";
import { chordDegreeName, parseKeyName } from "@/harmony";
import { ChordAnatomy, StudioPills, TheoryNotebook, type AnatomyNote, type AnatomyPlayback } from "@/components/theory-workbench";
import { legacyNotebookCards, mergeNotebookCards, notebookSummary, type NotebookSnapshot as Snapshot } from "@/theory-notebook";
import { changeNotebook, flushNotebook, initializeNotebook, useNotebook } from "@/notebook-store";
import "./theory-studio.css";

type Tuning = keyof typeof guitarTunings;
const npsColors = ["#2F6B48", "#3B72D2", "#7850C5", "#AD6106", "#C01D66", "#087D96", "#568511"];
const cagedColors = { C: "#66882E", A: "#BC4669", G: "#7957BB", E: "#3179BF", D: "#218575" } as const;
type CagedLetter = keyof typeof cagedColors;
const cagedLetters = Object.keys(cagedColors) as CagedLetter[];
function cagedLetter(positionId: string): CagedLetter | undefined {
  const name = positionId.split(":")[0];
  return cagedLetters.find((letter) => letter === name);
}

type Layer = "scale" | "caged" | "3nps" | "chord" | "identify";
type Panel = "none" | "drill" | "groove" | "ear" | "lessons" | "anatomy" | "deck" | "notebook";
type LabelMode = "degree" | "name" | "interval";
const recentWorkbenchPanel: Record<"drill" | "theory", Panel | undefined> = { drill: undefined, theory: undefined };
export type FretboardSoloContext = { key: string; tuning: Tuning; minFret: number; maxFret: number };
const intervalLabels = ["纯一", "小二", "大二", "小三", "大三", "纯四", "增四", "纯五", "小六", "大六", "小七", "大七"];
const chordNames = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
function capoNumber(value: string | number | null | undefined) {
  const num = typeof value === "number" ? value : Number(value?.match(/\d+/)?.[0] ?? 0);
  return Number.isFinite(num) ? Math.min(12, Math.max(0, Math.trunc(num))) : 0;
}
type Shape = (number | null)[];
const fretNumbers = Array.from({ length: MAX_FRET + 1 }, (_, index) => index);
const fretMarkers = new Set([3, 5, 7, 9, 12, 15, 17]);

export function TheoryStudio({
  close,
  message,
  saveDrill,
  insertDrill,
  mode = "theory",
  initialPanel = "lessons",
  songGroove,
  insertGroove,
  canInsertGrooveInterlude,
  songContext,
  onOpenTuner,
  onSoloFromFretboard,
  deckBridge,
}: {
  close: () => void;
  message: Message;
  saveDrill: (score: Score) => void;
  insertDrill?: ComponentProps<typeof TheoryDrill>["insert"];
  mode?: "drill" | "theory";
  initialPanel?: Panel;
  songGroove?: ReturnType<typeof scoreGrooveProgression>;
  insertGroove?: ComponentProps<typeof TheoryGroove>["insert"];
  canInsertGrooveInterlude?: boolean;
  songContext?: { key?: string | null; capo?: string | number | null; fingeringKey?: boolean };
  onOpenTuner?: () => void;
  onSoloFromFretboard?: (context: FretboardSoloContext) => void;
  deckBridge?: DeckBridge;
}) {
  const [tuningId, setTuning] = useState<Tuning>("standard");
  const [root, setRoot] = useState(songGroove?.root ?? 0);
  const [scale, setScale] = useState<ScaleId>(songGroove?.minor ? "natural_minor" : "major");
  const [layer, setLayer] = useState<Layer>("scale");
  const [positionId, setPositionId] = useState("");
  const [labels, setLabels] = useState<LabelMode>("degree");
  const [capo, setCapo] = useState(0);
  const [capsules, setCapsules] = useState(false);
  const [importingNotes, setImportingNotes] = useState(false);
  const notesImport = useRef(false);
  const [compact, setCompact] = useState(() => window.innerHeight <= 760);
  const [muted, setMuted] = useState(false);
  const [tone, setTone] = useState<OscillatorType>("triangle");
  const [warmupRequest, requestWarmup] = useState(0);
  const notes = useNotebook((state) => state.cards);
  const notebookReady = useNotebook((state) => state.ready);
  const notebookLocked = useNotebook((state) => state.locked);
  const notebookSaveState = useNotebook((state) => state.saveState);
  const [noteId, setNoteId] = useState("");
  const note = notes.find((item) => item.id === noteId) ?? notes[0];
  const [animated, setAnimated] = useState<{ string: number; fret: number }>();
  const timers = useRef<number[]>([]);
  const pendingShape = useRef(0);
  const [wood, setWood] = useState<"maple" | "rosewood">("maple");
  const [selected, setSelected] = useState<{ string: number; fret: number; seq: number }>();
  const [chord, setChord] = useState("C");
  const [fetchedShapes, setShapes] = useState<Shape[]>([]);
  const [shapeKey, setShapeKey] = useState("");
  const [shapeIndex, setShapeIndex] = useState(0);
  const [picked, setPicked] = useState<Shape>(Array(6).fill(null));
  const [identified, setIdentified] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [panel, setPanel] = useState<Panel>(() => songGroove ? initialPanel : recentWorkbenchPanel[mode] ?? initialPanel);
  const [grooveMounted, setGrooveMounted] = useState(panel === "groove");
  const [addedChord, setAddedChord] = useState<{ id: number; step: ProgressionStep }>();
  useEffect(() => { recentWorkbenchPanel[mode] = panel; }, [mode, panel]);
  useEffect(() => { if (panel === "anatomy") setLayer((current) => current === "identify" ? current : "chord"); }, [panel]);
  const drillRecords = useDrillProgress((state) => state.sessions);
  const oldDrillRecords = useDrillProgress((state) => state.legacy);
  const drillReady = useDrillProgress((state) => state.ready);
  useEffect(() => {
    if (mode === "drill") void initializeDrillProgress().catch(() => undefined);
  }, [mode]);
  const dailySummary = useMemo(() => drillStats(drillRecords, "", new Date(), oldDrillRecords), [drillRecords, oldDrillRecords]);
  const [deckKey, setDeckKey] = useState<DeckKeyChoice>();
  const [deckFretPick, setDeckFretPick] = useState<{ pc: number }>();
  const [drillStep, setDrillStep] = useState<DrillStep | null>(null);
  const [drillNext, setDrillNext] = useState<DrillStep | null>(null);
  const showDrillStep = useCallback((step: DrillStep | null, next?: DrillStep | null) => {
    setDrillStep(step);
    setDrillNext(next ?? null);
  }, []);
  const [grooveShape, setGrooveShape] = useState<Shape | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const tuning = useMemo(() => guitarTunings[tuningId].midi.map((open) => open + capo), [tuningId, capo]);
  const boardKey = panel === "deck" ? deckKey : undefined;
  const boardRoot = boardKey?.root ?? root;
  const boardScale = boardKey ? (boardKey.minor ? "natural_minor" : "major") : scale;
  const boardLayer = panel === "deck" && (layer === "chord" || layer === "identify") ? "scale" : layer;
  const positions = boardLayer === "caged" ? cagedPositions(boardRoot, boardScale, tuning)
    : boardLayer === "3nps" ? threeNotePositions(boardRoot, boardScale, tuning) : [];
  const active = positions.find((position) => position.id === positionId) ?? (positionId ? positions.find((position) => position.id.startsWith(positionId + ":")) : undefined);
  const cagedFocus = boardLayer === "caged" ? cagedLetter(positionId) : undefined;
  const cagedControl = boardLayer === "caged" ? cagedFocus ?? "all" : "off";
  const focusedCoordinate = boardLayer === "caged" ? !!cagedFocus : boardLayer === "3nps" && !!active;
  const coordinateOutlines = ["caged", "3nps"].includes(boardLayer) ? positions.flatMap((position) => {
    const letter = cagedLetter(position.id);
    const isNps = boardLayer === "3nps";
    if (isNps ? (active && position.id !== active.id) : (!letter || (cagedFocus && letter !== cagedFocus))) return [];
    const bands = isNps ? position.frets.map((frets) => [frets[0], frets[frets.length - 1]] as const) : cagedPositionBands(position.id);
    if (!bands) return [];
    const topDown = [...bands].reverse();
    const rightEdge = topDown.flatMap(([, last], row) => [[last * 10 + 9.4, row * 10 + .5], [last * 10 + 9.4, row * 10 + 9.5]]);
    const leftEdge = topDown.flatMap(([first], row) => [[first * 10 + .6, row * 10 + .5], [first * 10 + .6, row * 10 + 9.5]]).reverse();
    const low = Math.min(...bands.map(([first]) => first)), high = Math.max(...bands.map(([, last]) => last));
    const marker = isNps ? `${Number(position.id) + 1} 把` : `${letter} 形`;
    const color = isNps ? npsColors[Number(position.id)] : cagedColors[letter!];
    const label = isNps ? `第 ${Number(position.id) + 1} 把 · ${position.label}` : position.label;
    return [{ position, marker, label, color, path: [...rightEdge, ...leftEdge].map((pair) => pair.join(",")).join(" "),
      center: (low + high + 1) / 36 * 100 }];
  }) : [];
  const practiceFrets = panel === "drill" ? active?.frets.flat() : undefined;
  const practiceLow = practiceFrets?.length ? Math.min(...practiceFrets) : undefined;
  const practiceHigh = practiceFrets?.length ? Math.max(...practiceFrets) : undefined;
  const practiceBounds = useMemo<DrillPositionBounds | undefined>(() => practiceLow === undefined || practiceHigh === undefined
    ? undefined : [practiceLow, practiceHigh], [practiceLow, practiceHigh]);
  const allowed = scalePitches(boardRoot, boardScale);
  const queryKey = `${chord}:${tuning.join(",")}`;
  const shapes = shapeKey === queryKey ? fetchedShapes : [];
  const activeShape = grooveShape ?? (boardLayer === "chord" ? shapes[shapeIndex] : boardLayer === "identify" ? picked : undefined);

  function cancelAudition() {
    timers.current.forEach((timer) => window.clearTimeout(timer));
    timers.current = [];
    setAnimated(undefined);
    const context = audio.current;
    audio.current = null;
    if (context) void context.close().catch(() => {});
  }

  const loadNotebook = useCallback(async () => {
    try { await initializeNotebook(); return true; }
    catch (error) { message("无法读取乐理收集本：" + String(error), true); return false; }
  }, [message]);

  const saveNotebookNow = useCallback(() => {
    void flushNotebook().catch((error) => message("收集本尚未保存：" + String(error), true));
  }, [message]);

  useEffect(() => {
    if (panel !== "notebook") return;
    void loadNotebook();
    return saveNotebookNow;
  }, [loadNotebook, panel, saveNotebookNow]);

  const getSnapshot = (): Snapshot => ({ tuningId, root, scale, layer, positionId, capo, labels, chord, picked, shapeIndex, capsules });

  async function importOldNotes(file: File) {
    if (notesImport.current) return;
    if (file.size > 128 * 1024 * 1024) { message("旧版备份超过 128 MiB。", true); return; }
    notesImport.current = true;
    setImportingNotes(true);
    try {
      const raw = await invoke<unknown[]>("read_legacy_theory_notes", new Uint8Array(await file.arrayBuffer()));
      const incoming = await legacyNotebookCards(raw);
      const { added, merged, skipped } = mergeNotebookCards(useNotebook.getState().cards, incoming);
      if (!incoming.length) { message("这份备份里没有收集本卡片。"); return; }
      if (added.length && !changeNotebook(() => merged, message)) return;
      if (added.length) { await flushNotebook(); setNoteId(added[0].id); }
      message(`旧版收集本：导入 ${added.length} 张，跳过 ${skipped} 张已有卡片。`);
    } catch (error) { message("无法导入旧版收集本：" + String(error), true); }
    finally { notesImport.current = false; setImportingNotes(false); }
  }

  async function captureNote() {
    const snapshot = getSnapshot();
    const summary = notebookSummary(snapshot);
    const id = crypto.randomUUID();
    if (!await loadNotebook()) return;
    if (changeNotebook((cards) => [{ id, title: pitchNames[root] + " " + scales[scale].label,
      tag: layer === "chord" || layer === "identify" ? "和弦" : layer === "caged" ? "CAGED" : "音阶", body: "", summary, snapshot }, ...cards], message)) {
      setNoteId(id);
      setPanel("notebook");
    }
  }

  function restoreNote(saved: Snapshot) {
    setDrillStep(null);
    setDrillNext(null);
    setGrooveShape(null);
    setRoot(saved.root);
    setScale(saved.scale);
    setCapo(saved.capo);
    setCapsules(saved.capsules ?? false);
    setLabels(saved.labels);
    setTuning(saved.tuningId);
    setLayer(saved.layer);
    setPositionId(saved.positionId);
    setChord(saved.chord);
    setPicked(saved.picked);
    if (layer === saved.layer && chord === saved.chord && tuningId === saved.tuningId && capo === saved.capo) {
      setShapeIndex(Math.min(saved.shapeIndex, Math.max(0, shapes.length - 1)));
    } else {
      pendingShape.current = saved.shapeIndex;
    }
  }

  function syncScore() {
    if (!songContext?.key) return;
    const parsed = parseKeyName(songContext.key);
    const nextCapo = capoNumber(songContext.capo);
    const concertRoot = pitchClass(parsed.root + (songContext.fingeringKey ? nextCapo : 0));
    setRoot(concertRoot);
    if (parsed.minor !== scales[scale].minor) setScale(parsed.minor ? "natural_minor" : "major");
    setCapo(nextCapo);
    setPositionId("");
    setGrooveShape(null);
    if (panel === "anatomy") { setChord(chordNames[concertRoot] + (parsed.minor ? "m" : "")); setLayer("chord"); }
    else if (layer === "chord" || layer === "identify") setLayer("scale");
    message("已同步当前曲谱调性与变调夹。");
  }

  const selectPanel = (target: Panel) => {
    cancelAudition();
    setDrillStep(null);
    setDrillNext(null);
    setGrooveShape(null);
    if (target !== "ear") requestWarmup(0);
    if (target === "groove") setGrooveMounted(true);
    if (target === "anatomy" && panel !== "anatomy") setLayer("chord");
    else if (target !== "anatomy" && layer === "identify") setLayer("scale");
    setPanel(target);
  };

  function addAnatomyChord(name: string, frets: Shape) {
    const step: ProgressionStep = { chord: name, roman: chordDegreeName(name, chordNames[root] + (scales[scale].minor ? "m" : "")), beats: 4,
      voicing: { frets: [...frets], tuning: [...tuning] } };
    setAddedChord((previous) => ({ id: (previous?.id ?? 0) + 1, step }));
    selectPanel("groove");
    message(`已将 ${name} 的当前把位追加到和弦进行。`);
  }

  function auditionAnatomy(points: AnatomyNote[], style: AnatomyPlayback) {
    cancelAudition();
    void audition(points.map(({ string, fret }) => tuning[string] + fret), style === "strum" ? .018 : style === "arpeggio" ? .16 : 0, points);
  }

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
    setPositionId(sync.caged && sync.caged !== "ALL" ? sync.caged : "");
  }, []);

  useEffect(() => {
    if (layer !== "chord") return;
    let mounted = true;
    setShapes([]);
    setShapeIndex(0);
    setLoading(true);
    const timer = window.setTimeout(() => {
      void invoke<Shape[]>("theory_chord_shapes", { name: chord, tuning })
        .then((result) => { if (mounted) {
          setShapes(result);
          setShapeKey(queryKey);
          setShapeIndex(Math.min(pendingShape.current, Math.max(0, result.length - 1)));
          pendingShape.current = 0;
        } })
        .catch((error) => { if (mounted) { setShapes([]); setShapeKey(queryKey); message(String(error), true); } })
        .finally(() => { if (mounted) setLoading(false); });
    }, 140);
    return () => { mounted = false; window.clearTimeout(timer); };
  }, [layer, chord, queryKey, tuning, message]);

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
    timers.current.forEach((timer) => window.clearTimeout(timer));
    const context = audio.current;
    audio.current = null;
    if (context) void context.close().catch(() => {});
  }, []);

  async function audition(midi: number[], interval = 0.23, points: { string: number; fret: number }[] = []) {
    if (!midi.length || muted) return;
    try {
      const context = audio.current ?? new AudioContext();
      audio.current = context;
      await context.resume();
      if (audio.current !== context) return;
      midi.forEach((note, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const time = context.currentTime + 0.015 + index * interval;
        oscillator.type = tone;
        oscillator.frequency.value = midiFrequency(note, 440);
        gain.gain.setValueAtTime(0.001, time);
        gain.gain.exponentialRampToValueAtTime(tone === "triangle" ? 0.15 : 0.085, time + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.32);
        oscillator.connect(gain).connect(webAudioOutput(context));
        oscillator.start(time);
        oscillator.stop(time + 0.33);
        if (points[index]) timers.current.push(window.setTimeout(() => setAnimated(points[index]), (0.015 + index * interval) * 1000));
      });
      if (points.length) timers.current.push(window.setTimeout(() => setAnimated(undefined), (midi.length * interval + .12) * 1000));
    } catch (error) {
      message(`指板试听失败：${String(error)}`, true);
    }
  }

  function playShape(scaleOnly = false) {
    const shape = scaleOnly ? undefined : activeShape;
    const candidates = tuning.flatMap((open, string) => fretNumbers.flatMap((fret) => {
      const midi = open + fret;
      const visible = shape ? shape[string] === fret
        : active ? active.frets[string].includes(fret) : allowed.has(pitchClass(midi));
      return visible ? [{ midi, string, fret }] : [];
    })).sort((a, b) => a.midi - b.midi);
    const first = shape ? candidates[0]?.midi : candidates.find((candidate) => pitchClass(candidate.midi) === boardRoot)?.midi ?? candidates[0]?.midi;
    if (first === undefined) return;
    const sequence = candidates.filter((candidate, i) => (i === 0 || candidates[i - 1].midi !== candidate.midi) &&
      (shape || (candidate.midi >= first && candidate.midi <= first + 12)));
    cancelAudition();
    void audition(sequence.map((point) => point.midi), .23, sequence);
  }

  function playTriad() {
    const points = activeShape?.flatMap((fret, string) => fret === null ? [] : [{ fret, string }]);
    if (points?.length) { void audition(points.map((point) => tuning[point.string] + point.fret), .035, points); return; }
    void audition([0, scales[boardScale].minor ? 3 : 4, 7].map((step) => 48 + boardRoot + step), .035);
  }

  const workbenchId = useId();
  const tabs = mode === "drill"
    ? [
      { id: "drill", label: "指板练功房 (39)", icon: Zap },
      { id: "ear", label: "五阶练耳训练", icon: AudioLines },
    ] as const
    : [
      { id: "lessons", label: "28 节乐理课", icon: BookOpen },
      { id: "groove", label: "进行与律动", icon: ListMusic },
      { id: "anatomy", label: "和弦解剖", icon: Grid2X2 },
      { id: "deck", label: "真歌扒谱定调", icon: Headphones },
      { id: "notebook", label: "收集本", icon: Bookmark },
    ] as const;

  return (
    <section className="theory-studio" aria-label={mode === "theory" ? "扒谱与指板" : "每日练功"}>
      <div className="theory-board-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="m-0 text-base font-bold text-zinc-900">
              {pitchNames[boardRoot]} · {scales[boardScale].label}
            </h2>
            {boardLayer === "caged" && <span className="fretboard-caged-focus" style={{ color: cagedFocus ? cagedColors[cagedFocus] : undefined }}>
              {cagedFocus ? `聚焦 ${active?.label ?? cagedFocus + " 形"}` : "CAGED 全指板"}
            </span>}
            {boardLayer === "3nps" && <span className="fretboard-caged-focus" style={{ color: active ? npsColors[Number(active.id)] : undefined }}>
              {active ? `3NPS · 第 ${Number(active.id) + 1} 把 · ${active.label}` : `3NPS · 每弦三音 · 全 ${positions.length} 把`}
            </span>}
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-500">
              <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full bg-orange-500" />根音 1</span>
              <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full bg-violet-600" />三音 3/♭3</span>
              <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full bg-[#236B46]" />五音 5</span>
              <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-full border border-zinc-400 bg-white" />音阶音</span>
            </div>
          </div>
          <div className="fretboard-commands" aria-label="指板工具">
            <div className="fretboard-command-group" role="group" aria-label="指板木色与音色">
              <StudioPills<"maple" | "rosewood"> value={wood} onChange={setWood} label="指板木色" options={[["maple", "枫木"], ["rosewood", "玫瑰木"]]} />
              <Select value={tone} onValueChange={(value) => setTone(value as OscillatorType)}>
                <SelectTrigger size="sm" className="fretboard-tone-trigger" aria-label="指板试听音色">
                  <Guitar aria-hidden="true" /><SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" sideOffset={6} collisionPadding={10} className="studio-control-menu">
                  <SelectItem value="triangle">木吉他</SelectItem>
                  <SelectItem value="sine">柔和清音</SelectItem>
                  <SelectItem value="sawtooth">明亮电音</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="fretboard-command-group" role="group" aria-label="试听">
              <Button type="button" size="sm" variant="secondary" className="fretboard-audition" onClick={() => playShape()}>
                <Play aria-hidden="true" />播指型
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={playTriad}><AudioLines aria-hidden="true" />听和弦</Button>
            </div>
            <div className="fretboard-command-group" role="group" aria-label="指板视图">
              <Button type="button" size="sm" variant="ghost" disabled={!songContext?.key} onClick={syncScore}><RefreshCw aria-hidden="true" />同步曲谱</Button>
              <Toggle type="button" size="sm" pressed={compact} onPressedChange={setCompact} aria-label="精简指板"
                title={compact ? "展开指板" : "精简指板"}>
                {compact ? <ChevronsUpDown aria-hidden="true" /> : <ChevronsDownUp aria-hidden="true" />}{compact ? "展开" : "精简"}
              </Toggle>
              <Toggle type="button" size="sm" pressed={muted} onPressedChange={(value) => { cancelAudition(); setMuted(value); }}
                aria-label="指板静音" title={muted ? "取消静音" : "静音"}>
                {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}{muted ? "取消静音" : "静音"}
              </Toggle>
            </div>
            <Button type="button" size="sm" variant="ghost" className="fretboard-back" onClick={close}><ArrowLeft aria-hidden="true" />返回谱面</Button>
          </div>
        </div>

        {/* 0-17 Fretboard */}
        <div className="fretboard-scroll" data-compact={compact || undefined}>
          <div className="theory-fretboard" data-wood={wood} data-caged={coordinateOutlines.length > 0 || undefined} aria-label="六弦指板">
            {!!coordinateOutlines.length && <div className="fretboard-caged-overlay" aria-label="可见指板把位">
              <svg viewBox="0 0 180 60" preserveAspectRatio="none" aria-hidden="true">
                {coordinateOutlines.map(({ position, color, path }) => <polygon key={position.id} points={path}
                  fill={color} fillOpacity={focusedCoordinate ? .12 : .055}
                  stroke={color} strokeOpacity={focusedCoordinate ? .75 : .46}
                  strokeWidth={focusedCoordinate ? 1.65 : 1.2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />)}
              </svg>
              {coordinateOutlines.map(({ position, marker, color, label, center }) => <button key={position.id} type="button" className="fretboard-caged-mark"
                title={label} aria-label={label} aria-pressed={positionId === position.id}
                style={{ left: center + "%", backgroundColor: color }}
                onClick={() => setPositionId(positionId === position.id ? "" : position.id)}>{marker}</button>)}
            </div>}
            {[...tuning].reverse().map((open, index) => {
              const string = 5 - index;
              const spans = capsules && boardLayer === "caged" ? coordinateOutlines.map(({ position }) => position)
                .map((item) => item.frets[string]).filter((frets) => frets.length >= 2)
                .map((frets) => [Math.min(...frets), Math.max(...frets)]) : [];
              return <div className="theory-string" key={string}>
                {boardLayer === "identify" ? <button type="button" className="theory-string-name cursor-pointer text-xs font-semibold"
                  aria-label={(index + 1) + " 弦：切换空弦或哑音"} aria-pressed={picked[string] === 0}
                  onClick={() => { setPicked((previous) => previous.map((value, row) => row === string ? value === 0 ? null : 0 : value)); if (picked[string] !== 0) void audition([open]); }}>{noteName(open)}</button>
                  : <span className="theory-string-name fretboard-string-badge" title={noteName(open)}>
                      <small>{index + 1}</small><strong>{noteName(open).replace(/-?\d+$/, "")}</strong>
                    </span>}
                {fretNumbers.map((fret) => {
                  const midi = open + fret;
                  const spansHere = spans.filter(([left, right]) => left <= fret && right >= fret);
                  const capsuleEdge = spansHere.length ? [
                    spansHere.every(([left]) => fret === left) ? "start" : "",
                    spansHere.every(([, right]) => fret === right) ? "end" : "",
                  ].filter(Boolean).join(" ") || "inside" : undefined;
                  const visible = activeShape ? activeShape[string] === fret
                    : boardLayer === "chord" ? false : allowed.has(pitchClass(midi)) ||
                      (boardLayer === "3nps" && coordinateOutlines.some(({ position }) => position.frets[string].includes(fret)));
                  const focusedFret = !focusedCoordinate || !coordinateOutlines.length ||
                    coordinateOutlines.some(({ position }) => position.frets[string].includes(fret));
                  const chordName = boardLayer === "chord" ? chord : boardLayer === "identify" ? identified[0] : undefined;
                  const displayRoot = drillStep?.key ?? (chordName ? parseKeyName(chordName).root : boardRoot);
                  const semi = pitchClass(midi - displayRoot);
                  const role = !visible ? undefined : semi === 0 ? "root" : (semi === 3 || semi === 4) ? "third" : semi === 7 ? "fifth" : "scale";
                  const playing = (animated?.string === string && animated.fret === fret) || drillStep?.notes.some((note) => note.string === string && note.fret === fret);
                  const nextUp = !playing && drillNext?.notes.some((note) => note.string === string && note.fret === fret);
                  return <button type="button" className="theory-cell" key={fret}
                    aria-label={`${index + 1} 弦 ${fret} 品 ${noteName(midi)}`}
                    aria-pressed={boardLayer === "identify" ? visible : selected?.string === string && selected.fret === fret}
                    data-scale={visible || undefined} data-role={role} data-open={fret === 0 || undefined}
                    data-string-row={index} data-last-fret={fret === MAX_FRET || undefined}
                    data-inlay={(fret === 12 ? index === 1 || index === 3 : fretMarkers.has(fret) && index === 2) || undefined}
                    data-caged-context={!activeShape && !focusedFret || undefined}
                    data-practice={playing || undefined} data-practice-next={nextUp || undefined} data-caged-capsule={capsuleEdge}
                    data-anatomy-voicing={panel === "anatomy" && activeShape && visible ? "" : undefined}
                    onClick={() => {
                      if (boardLayer === "identify") setPicked((previous) => previous.map((value, row) => row === string ? value === fret ? null : fret : value));
                      else setSelected((prev) => ({ string, fret, seq: (prev?.seq ?? 0) + 1 }));
                      if (panel === "deck") setDeckFretPick({ pc: pitchClass(midi) });
                      void audition([midi]);
                    }}>
                    {(visible || playing || nextUp) && <span>{labels === "name" ? pitchNames[pitchClass(midi)] : labels === "interval" ? intervalLabels[semi] : degreeLabel(midi, displayRoot)}</span>}
                  </button>;
                })}
              </div>;
            })}
            <span />
            {fretNumbers.map((fret) => (
              <span className="theory-fret-number" data-fret-marker={fretMarkers.has(fret) || undefined} key={fret}>
                <span>{fret}</span>
              </span>
            ))}
          </div>
        </div>

        <div className="theory-controls border-t border-zinc-100 pt-1.5">
          {boardKey ? <span className="text-xs text-zinc-500">指板跟随真歌选调</span> : <>
          <label>调号 <StudioSelect label="指板调号" value={root}
            options={pitchNames.map((name, index) => [index, name])}
            onChange={(value) => { setRoot(Number(value)); setPositionId(""); }} /></label>
          <StudioSelect label="音阶" value={scale}
            options={Object.entries(scales).map(([id, value]) => [id, value.label])}
            onChange={(value) => { setScale(value as ScaleId); setPositionId(""); }} /></>}
          <StudioPills<LabelMode> label="指板标注" value={labels} onChange={setLabels} options={[["degree", "音级"], ["name", "音名"], ["interval", "音程"]]} />
          <ToggleGroup type="single" size="sm" variant="outline" aria-label="指板坐标" value={boardLayer === "3nps" ? "3nps" : "caged"}>
            <ToggleGroupItem value="caged" className="h-7 text-[11px]" title="显示 CAGED 五把位"
              onClick={() => { if (boardLayer !== "caged") { setLayer("caged"); setPositionId(""); setGrooveShape(null); } }}>CAGED</ToggleGroupItem>
            <ToggleGroupItem value="3nps" className="h-7 text-[11px]" title="显示每弦三音把位"
              onClick={() => { if (boardLayer !== "3nps") { setLayer("3nps"); setPositionId(""); setGrooveShape(null); setCapsules(false); } }}>3NPS</ToggleGroupItem>
          </ToggleGroup>
          {boardLayer !== "3nps" && <ToggleGroup type="single" size="sm" className="studio-segmented fretboard-caged-controls" aria-label="CAGED 把位"
            value={cagedControl} onValueChange={(next) => {
              if (!next) return;
              setLayer(next === "off" ? "scale" : "caged");
              setPositionId(next === "off" || next === "all" ? "" : next);
              setGrooveShape(null);
            }}>
            <ToggleGroupItem value="off" title="隐藏 CAGED 把位框">关</ToggleGroupItem>
            <ToggleGroupItem value="all" title="显示全指板的 CAGED 把位">全</ToggleGroupItem>
            {cagedLetters.map((letter) => <ToggleGroupItem value={letter} title={`聚焦 ${letter} 形`} key={letter}
              style={{ color: cagedControl === letter ? "#fff" : cagedColors[letter], backgroundColor: cagedControl === letter ? cagedColors[letter] : undefined }}>{letter}</ToggleGroupItem>)}
          </ToggleGroup>}
          {boardLayer === "3nps" && <ToggleGroup type="single" size="sm" className="studio-segmented fretboard-nps-controls" aria-label="3NPS 把位"
            value={active?.id ?? "all"} onValueChange={(next) => { if (next) setPositionId(next === "all" ? "" : next); }}>
            <ToggleGroupItem value="all" title="显示全指板的 3NPS 把位">全</ToggleGroupItem>
            {npsColors.map((color, index) => {
              const id = String(index), option = positions.find((position) => position.id === id);
              return <ToggleGroupItem key={id} value={id} disabled={!option}
                title={option ? `第 ${index + 1} 把 · ${option.label}` : "当前调弦下该把位超出可见品位"}
                style={active?.id === id ? { color: "white", backgroundColor: color } : undefined}>{index + 1} 把</ToggleGroupItem>;
            })}
          </ToggleGroup>}
          <label>调弦 <StudioSelect label="指板调弦" value={tuningId} onChange={(value) => {
            setTuning(value as Tuning); setPositionId(""); setSelected(undefined);
          }} options={Object.entries(guitarTunings).map(([id, value]) => [id, value.label])} /></label>
          {layer === "caged" && <Button type="button" size="sm" variant={capsules ? "secondary" : "outline"}
            aria-pressed={capsules} onClick={() => setCapsules(!capsules)}>双音胶囊</Button>}
          <label>Capo <StudioSelect label="指板变调夹" value={capo}
            onChange={(value) => { setCapo(Number(value)); setPositionId(""); }}
            options={Array.from({ length: 13 }, (_, index) => [index, index === 0 ? "不夹" : index + " 品"] as const)} /></label>
        </div>
      </div>

      <div className="theory-workbench-nav">
        <div className="theory-workbench-tabs" role="tablist" aria-label={mode === "drill" ? "每日练功分区" : "扒谱与指板分区"}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]"));
            const index = buttons.findIndex((button) => button === event.target);
            if (index < 0) return;
            const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
              : event.key === "ArrowLeft" ? (index - 1 + buttons.length) % buttons.length
                : event.key === "ArrowRight" ? (index + 1) % buttons.length : -1;
            if (next < 0) return;
            event.preventDefault();
            buttons[next]?.focus();
          }}>
          {tabs.map(({ id, label, icon: Icon }) => <button key={id} id={`${workbenchId}-${id}`} type="button" role="tab"
            aria-selected={panel === id} aria-controls={`${workbenchId}-panel`} tabIndex={panel === id ? 0 : -1}
            onClick={() => selectPanel(id)}><Icon aria-hidden="true" />{label}</button>)}
        </div>
        {mode === "drill" ? <div className="theory-workbench-actions">
            {drillReady && <span className="theory-daily-summary">
              今日 {Math.round(dailySummary.todaySeconds / 60)} 分钟
              {dailySummary.streak > 0 ? ` · 连续 ${dailySummary.streak} 天` : ""}
            </span>}
            <Button type="button" variant="ghost" size="sm" onClick={() => { selectPanel("ear"); requestWarmup((n) => n + 1); }}>
              <Clock3 aria-hidden="true" />5 分钟练耳热身
            </Button>
          </div>
          : <div className="theory-workbench-actions">
            {onSoloFromFretboard && <Button type="button" variant="ghost" size="sm" onClick={() => {
              const range = active?.frets.flat() ?? [];
              onSoloFromFretboard({ key: chordNames[root] + (scales[scale].minor ? "m" : ""), tuning: tuningId,
                minFret: range.length ? Math.min(...range) : 5, maxFret: range.length ? Math.max(...range) : 12 });
            }}><Sparkles aria-hidden="true" />按当前把位编 Solo</Button>}
            <Button type="button" variant="ghost" size="sm" onClick={captureNote}><Bookmark aria-hidden="true" />收藏当前指板</Button>
          </div>}
      </div>

      <div className="theory-workbench-stage" id={`${workbenchId}-panel`} role="tabpanel" aria-labelledby={`${workbenchId}-${panel}`}>
      {panel === "drill" && <TheoryDrill root={root} tuning={tuning} position={active?.id ?? ""} positionBounds={practiceBounds} onStep={showDrillStep} save={saveDrill} insert={insertDrill} message={message} />}
      {grooveMounted && <Card className="p-4 studio-groove-pane" hidden={panel !== "groove"}><TheoryGroove root={root} minor={scales[scale].minor} tuning={tuning}
        active={panel === "groove"} addedChord={addedChord}
        initialSteps={songGroove?.steps} initialBpm={songGroove?.bpm} insert={insertGroove} canInsertInterlude={canInsertGrooveInterlude}
        onShape={setGrooveShape} save={saveDrill} message={message} /></Card>}
      {panel === "ear" && <EarTrainer root={root} minor={scales[scale].minor} message={message} warmupRequest={warmupRequest} />}
      {panel === "deck" && <RealSongDeck message={message} minor={scales[scale].minor} fretPick={deckFretPick} previewKey={setDeckKey} bridge={deckBridge} />}
      {panel === "anatomy" && <ChordAnatomy root={root} degrees={scales[scale].intervals} tuning={tuning}
        reverse={layer === "identify"} onReverse={(reverse) => setLayer(reverse ? "identify" : "chord")}
        chord={chord} onChord={(name) => { setChord(name); setLayer("chord"); }} picked={picked} onClear={() => setPicked(Array(6).fill(null))}
        matches={identified} shapes={shapes} shape={shapes[shapeIndex]} shapeIndex={shapeIndex} onShape={setShapeIndex}
        loading={layer === "chord" && (loading || queryKey !== shapeKey)} play={auditionAnatomy} addToGroove={addAnatomyChord} />}
      {panel === "notebook" && (notebookReady ? <TheoryNotebook<Snapshot> notes={notes} active={note} onSelect={setNoteId} onAdd={() => void captureNote()}
        onRestore={restoreNote} onRemove={(id) => { changeNotebook((cards) => cards.filter((item) => item.id !== id), message); }}
        importing={importingNotes} onImport={(file) => void importOldNotes(file)}
        locked={notebookLocked} saveState={notebookSaveState} onRetrySave={saveNotebookNow}
        onReplaceSnapshot={() => {
          if (!note) return;
          const snapshot = getSnapshot();
          changeNotebook((cards) => cards.map((item) => item.id === note.id ? { ...item, snapshot, summary: notebookSummary(snapshot) } : item), message);
        }}
        onChange={(patch) => { changeNotebook((cards) => cards.map((item) => item.id === note?.id ? { ...item, ...patch } : item), message); }} />
        : <Button type="button" variant="outline" onClick={() => void loadNotebook()}>读取收集本 / 重试</Button>)}
      {panel === "lessons" && <TheoryLessons tuning={tuning} lastClick={selected} onSync={syncFromLesson}
        onPlayScale={() => playShape(true)} onPlayChord={playTriad} onOpenTuner={onOpenTuner} />}
      </div>
    </section>
  );
}
