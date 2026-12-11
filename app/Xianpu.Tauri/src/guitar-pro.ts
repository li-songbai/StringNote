import { Settings, importer, model } from "@coderline/alphatab/core";
import type { TabBar, TabSection } from "@/tab";

const maxFileBytes = 16 * 1024 * 1024;

function checkGpArchive(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const invalid = "Guitar Pro 压缩包不完整或含有不支持的目录。";
  for (let end = data.length - 22; end >= Math.max(0, data.length - 65557); end--) {
    if (view.getUint32(end, true) !== 0x06054b50 || end + 22 + view.getUint16(end + 20, true) !== data.length) continue;
    const entries = view.getUint16(end + 10, true);
    let offset = view.getUint32(end + 16, true);
    if (view.getUint32(end + 4, true) !== 0 || !entries || entries > 1024
      || view.getUint16(end + 8, true) !== entries || offset + view.getUint32(end + 12, true) !== end) {
      throw new Error(invalid);
    }
    let size = 0;
    let hasScore = false;
    const decoder = new TextDecoder();
    for (let index = 0; index < entries; index++) {
      if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw new Error(invalid);
      size += view.getUint32(offset + 24, true);
      if (size > maxFileBytes) throw new Error("Guitar Pro 解压后的数据超过 16 MiB。");
      const nameEnd = offset + 46 + view.getUint16(offset + 28, true);
      const next = nameEnd + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
      if (next > end) throw new Error(invalid);
      hasScore ||= /(?:^|\/)score\.gpif$/i.test(decoder.decode(data.subarray(offset + 46, nameEnd)));
      offset = next;
    }
    if (offset !== end || !hasScore) throw new Error(invalid);
    return;
  }
  throw new Error(invalid);
}

export function loadGuitarPro(bytes: ArrayBuffer, name: string) {
  const data = new Uint8Array(bytes);
  if (!data.length || data.length > maxFileBytes) throw new Error("Guitar Pro 文件为空或超过 16 MiB。");
  if (/\.gp$/i.test(name)) checkGpArchive(data);
  if (/\.gpx$/i.test(name) && data[0] === 66 && data[1] === 67 && data[2] === 70 && data[3] === 90
    && (data.length < 8 || new DataView(bytes).getUint32(4, true) > maxFileBytes)) {
    throw new Error("GPX 解压后的数据超过导入上限。");
  }

  const settings = new Settings();
  let score = importer.ScoreLoader.loadScoreFromBytes(data, settings);
  const labels = (parsed: model.Score) => [parsed.title, parsed.artist, ...parsed.tracks.map((track) => track.name)].join(" ");
  if (/\.gp[345]$/i.test(name) && labels(score).includes("\uFFFD")) {
    settings.importer.gp3To5encoding = "gb18030";
    const chinese = importer.ScoreLoader.loadScoreFromBytes(data, settings);
    if (!labels(chinese).includes("\uFFFD") && /\p{Script=Han}/u.test(labels(chinese))) {
      score = chinese;
    } else {
      settings.importer.gp3To5encoding = "windows-1252";
      score = importer.ScoreLoader.loadScoreFromBytes(data, settings);
    }
  }
  if (!score.masterBars.length || score.masterBars.length > 2048) {
    throw new Error("曲谱没有有效小节，或超过 2048 小节的导入上限。");
  }
  const tracks = score.tracks.flatMap((track) => track.staves.filter((staff) =>
    !staff.isPercussion && staff.tuning.length === 6
    && staff.tuning.every((note) => Number.isInteger(note) && note >= 1 && note <= 127)
    && staff.bars.some((bar) => bar.voices.some(hasNotes))));
  if (!tracks.length) throw new Error("该曲谱没有包含音符的六弦轨道。");
  const guitars = tracks.filter((staff) => staff.track.playbackInfo.program >= 24 && staff.track.playbackInfo.program <= 31);
  return { score, tracks: guitars.length ? guitars : tracks, name };
}

export type GuitarProImport = ReturnType<typeof loadGuitarPro>;

function hasNotes(voice: model.Voice) {
  return voice.beats.some((beat) => !beat.isEmpty && beat.notes.length > 0);
}

function meter(bar: model.MasterBar) {
  return `${bar.timeSignatureNumerator}/${bar.timeSignatureDenominator}`;
}

function convertBar(source: model.Bar, master: model.MasterBar, baseMeter: string, warnings: Set<string>): TabBar {
  const nominal = master.calculateDuration(false);
  const actual = master.calculateDuration(true);
  if (master.isAnacrusis && (actual <= 0 || actual > nominal)) {
    throw new Error(`第 ${source.index + 1} 小节的弱起时长无效。`);
  }
  const pickup = master.isAnacrusis && actual < nominal ? Math.max(1, Math.round(actual)) : undefined;
  const ticks = pickup ?? nominal;
  const voices = source.voices.filter(hasNotes);
  if (voices.length > 1) warnings.add("多声部已合并。");
  const byStart = new Map<number, model.Beat[]>();
  for (const voice of voices.length ? voices : source.voices.slice(0, 1)) {
    for (const beat of voice.beats) {
      if (beat.isEmpty) continue;
      if (beat.graceType !== model.GraceType.None) {
        warnings.add("倚音未保留。");
        continue;
      }
      const time = Math.round(beat.displayStart);
      const group = byStart.get(time);
      if (group) group.push(beat);
      else byStart.set(time, [beat]);
    }
  }
  const groups = [...byStart].sort(([left], [right]) => left - right);
  const toColumn = (time: number, columns: number) => Math.max(0, Math.min(columns - 1, Math.round(time * columns / ticks)));
  let columns = groups.length ? 0 : 8;
  let bestError = Infinity;
  for (let count = 4; groups.length && count <= 64; count++) {
    const indices = groups.map(([time]) => toColumn(time, count));
    if (new Set(indices).size !== groups.length) continue;
    const error = groups.reduce((total, [time], index) => total + Math.abs(time - indices[index] * ticks / count), 0);
    if (error < bestError) {
      columns = count;
      bestError = error;
    }
  }
  if (columns === 0) throw new Error(`第 ${source.index + 1} 小节的节奏超过 64 列网格可表示的密度。`);
  if (groups.length && bestError > 0.01) warnings.add("部分音符起点已就近对齐。");
  if (![0, 1, 2].includes(master.alternateEndings)) warnings.add("部分复杂反复房未保留。");
  const signature = meter(master);
  const bar: TabBar = {
    ColumnCount: columns, Marker: master.section?.text || master.section?.marker,
    TimeSignature: signature === baseMeter ? undefined : signature, PickupTicks: pickup,
    RepeatStart: master.isRepeatStart, RepeatEnd: master.repeatCount > 1,
    RepeatCount: Math.max(2, Math.min(16, master.repeatCount)),
    AlternateEnding: [1, 2].includes(master.alternateEndings) ? master.alternateEndings : 0,
    Notes: [], ColumnMetas: [],
  };
  for (const [time, group] of groups) {
    const column = toColumn(time, columns);
    const primary = group.find((beat) => beat.notes.length) ?? group[0];
    const notes = group.flatMap((beat) => beat.notes);
    const { BrushType, AccentuationType } = model;
    const strums: Partial<Record<model.BrushType, string>> = {
      [BrushType.BrushDown]: "Down", [BrushType.BrushUp]: "Up",
      [BrushType.ArpeggioDown]: "Arpeggio", [BrushType.ArpeggioUp]: "Arpeggio",
    };
    const strum = group.some((beat) => beat.slap) ? "Slap" : strums[primary.brushType];
    const duration = [1, 2, 4, 8, 16, 32, 64].includes(primary.duration) ? primary.duration : undefined;
    if (!duration || primary.dots > 1 || primary.tupletNumerator > 7) warnings.add("部分短时值、多附点或连音已简化。");
    bar.ColumnMetas.push({
      Column: column, IsRest: notes.length === 0, Duration: duration, Dotted: primary.dots > 0,
      TupletGroup: primary.tupletNumerator >= 2 && primary.tupletNumerator <= 7 ? primary.tupletNumerator : 0,
      Strum: strum, PalmMute: group.some((beat) => beat.isPalmMute) || (notes.length > 0 && notes.every((note) => note.isPalmMute)),
      LetRing: group.some((beat) => beat.isLetRing),
      Accent: notes.some((note) => note.accentuated === AccentuationType.Normal || note.accentuated === AccentuationType.Heavy),
    });
    const strings = new Set<number>();
    for (const note of notes) {
      if (note.string < 1 || note.string > 6 || (!note.isDead && (note.fret < 0 || note.fret > 36))) {
        throw new Error(`第 ${source.index + 1} 小节含有无法表示的弦号或品位。`);
      }
      if (strings.has(note.string)) continue;
      strings.add(note.string);
      const link = note.tieDestination ? "Tie" : note.slideTarget ? "Slide" : note.hammerPullDestination
        ? (note.hammerPullDestination.fret >= note.fret ? "HammerOn" : "PullOff") : undefined;
      const { VibratoType, HarmonicType, SlideInType, SlideOutType } = model;
      const technique = note.harmonicType === HarmonicType.Natural ? "NaturalHarmonic"
        : note.harmonicType === HarmonicType.Pinch ? "PinchHarmonic"
        : note.harmonicType !== HarmonicType.None ? "ArtificialHarmonic"
        : note.vibrato === VibratoType.Wide ? "WideVibrato"
        : note.vibrato === VibratoType.Slight ? "Vibrato"
        : note.slideInType !== SlideInType.None ? "SlideIn"
        : note.slideOutType !== SlideOutType.None && !link ? "SlideOut"
        : note.isGhost ? "GhostNote" : undefined;
      bar.Notes.push({
        Column: column, StringIndex: 6 - note.string, Fret: note.isDead ? "x" : String(note.fret),
        LinkToNext: link, Technique: technique,
        BendCurve: note.bendPoints?.map((point) => ({ Position: point.offset / 60, Semitones: point.value / 2 })),
      });
    }
  }
  return bar;
}

export function convertGuitarPro(source: GuitarProImport, staff: model.Staff) {
  const { score, name } = source;
  if (score.masterBars.length !== staff.bars.length || staff.capo < 0 || staff.capo > 12) {
    throw new Error("该轨道的小节数或变调夹位置超出弦笺支持的范围。");
  }
  const warnings = new Set<string>();
  if (score.masterBars.some((bar) => bar.tempoAutomations.some((tempo) => tempo.value !== score.tempo))) {
    warnings.add("全谱按开头的 BPM 播放。");
  }
  const baseMeter = meter(score.masterBars[0]);
  const section: TabSection = {
    Title: staff.track.name.trim() || "吉他", TimeSignature: baseMeter, ColumnsPerBar: 8,
    OpenStringMidi: [...staff.tuning].reverse(), ShowRhythmStems: true,
    Bars: staff.bars.map((bar, index) => convertBar(bar, score.masterBars[index], baseMeter, warnings)),
  };
  if (!section.Bars.some((bar) => bar.Notes.length)) throw new Error("该轨道没有可保留的 TAB 音符。");
  const scoreJson = {
    Title: score.title.trim() || name.replace(/\.[^.]+$/, ""), Artist: score.artist.trim(),
    Capo: staff.capo ? String(staff.capo) : "", Bpm: Math.round(score.tempo),
    Category: staff.track.playbackInfo.program >= 26 ? "电吉他solo" : "指弹", Lines: [], TabSections: [section],
  };
  return { bytes: new TextEncoder().encode(JSON.stringify(scoreJson)), warnings: [...warnings] };
}
