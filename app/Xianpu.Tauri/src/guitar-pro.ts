import { Settings, importer, midi, model } from "@coderline/alphatab/core";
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

// GP3–5 has no encoding marker. AlphaTab defaults to Windows-1252, which
// often produces mojibake without any replacement character for Chinese files.
export function legacyGpEncoding(labels: readonly string[]): "utf-8" | "gb18030" | undefined {
  // TextDecoder Windows-1252 differs from the ISO-8859-1 byte mapping in 0x80–0x9f.
  const latin = new TextDecoder("windows-1252");
  const byteFor = new Map(Array.from({ length: 256 }, (_, byte) =>
    [latin.decode(Uint8Array.of(byte)), byte] as const));
  const nonAscii = labels.filter((label) => /[^\x00-\x7f]/.test(label));
  if (!nonAscii.length) return;
  const raw = nonAscii.map((label) => [...label].map((ch) => byteFor.get(ch)));
  if (raw.some((label) => label.some((byte) => byte === undefined))) return;
  const fields = raw.map((label) => Uint8Array.from(label as number[]));
  for (const encoding of ["utf-8", "gb18030"] as const) {
    try {
      const decoder = new TextDecoder(encoding, { fatal: true });
      const decoded = fields.map((field) => decoder.decode(field));
      // A GB guess needs legible Chinese, not merely byte sequences the decoder accepts.
      if (encoding === "utf-8" || decoded.some((label) => /\p{Script=Han}{2}/u.test(label))) return encoding;
    } catch { /* Keep looking, or keep the original Windows-1252 text. */ }
  }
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
  if (/\.gp[345]$/i.test(name)) {
    const encoding = legacyGpEncoding([score.title, score.artist, ...score.tracks.map((track) => track.name)]);
    if (encoding) {
      settings.importer.gp3To5encoding = encoding;
      const decoded = importer.ScoreLoader.loadScoreFromBytes(data, settings);
      if (![decoded.title, decoded.artist, ...decoded.tracks.map((track) => track.name)].some((label) => label.includes("\uFFFD"))) {
        score = decoded;
      }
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
  const graceFor = new Map<model.Note, model.Note>();
  for (const voice of voices.length ? voices : source.voices.slice(0, 1)) {
    const pending = new Map<number, model.Note>();
    for (const beat of voice.beats) {
      if (beat.isEmpty) continue;
      if (beat.graceType !== model.GraceType.None) {
        for (const note of beat.notes) {
          if (note.string < 1 || note.string > 6 || note.fret < 0 || note.fret > 36 || note.isDead) {
            warnings.add("部分倚音未保留。");
            continue;
          }
          if (pending.has(note.string)) warnings.add("部分倚音未保留。");
          pending.set(note.string, note);
        }
        continue;
      }
      for (const note of beat.notes) {
        const grace = pending.get(note.string);
        if (grace) { graceFor.set(note, grace); pending.delete(note.string); }
      }
      if (pending.size) { warnings.add("部分倚音未保留。"); pending.clear(); }
      const time = Math.round(beat.displayStart);
      const group = byStart.get(time);
      if (group) group.push(beat);
      else byStart.set(time, [beat]);
    }
    if (pending.size) warnings.add("部分倚音未保留。");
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
  if (columns === 0) {
    const lateStart = groups.some(([time]) => time >= ticks);
    const reason = lateStart
      ? "有拍位起点已经超出小节的拍号时长，请在原谱核对拍号、附点和休止。"
      : groups.length > 64
        ? `有 ${groups.length} 个不同拍位，超过 64 列网格上限；同拍多弦不算多列。`
        : "不同拍位在 64 列以内无法分开排入网格，请核对连音与细分。";
    throw new Error(`Guitar Pro「${source.staff.track.name.trim() || "吉他"}」第 ${source.index + 1} 小节（${meter(master)}）：${reason}`);
  }
  if (groups.length && bestError > 0.01) warnings.add("部分音符起点已就近对齐。");
  const volta = master.alternateEndings;
  const validVolta = Number.isInteger(volta) && volta >= 0 && volta <= 0xff;
  if (!validVolta) warnings.add("发现超出八遍范围的反复房，无法保留。");
  const signature = meter(master);
  const bar: TabBar = {
    ColumnCount: columns, Marker: master.section?.text || master.section?.marker,
    TimeSignature: signature === baseMeter ? undefined : signature, PickupTicks: pickup,
    RepeatStart: master.isRepeatStart, RepeatEnd: master.repeatCount > 1,
    RepeatCount: Math.max(2, Math.min(16, master.repeatCount)),
    AlternateEnding: [1, 2].includes(volta) ? volta : 0,
    AlternateEndingMask: validVolta && volta > 2 ? volta : undefined,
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
      const { VibratoType, HarmonicType, SlideInType, SlideOutType } = model;
      const link = note.tieDestination ? "Tie" : note.hammerPullDestination
        ? (note.hammerPullDestination.fret >= note.fret ? "HammerOn" : "PullOff") : note.slideTarget ? "Slide" : undefined;
      const vibrato = note.vibrato === VibratoType.Wide ? "WideVibrato" : note.vibrato === VibratoType.Slight ? "Vibrato" : undefined;
      const bends = note.bendPoints;
      let technique = vibrato as string | undefined;
      if (bends?.length) {
        const peak = Math.max(...bends.map((point) => point.value));
        const release = bends[bends.length - 1].value < peak;
        const pre = bends[0].value > 0;
        if (bends.some((point) => Math.abs(point.value / 2) > 12)) warnings.add("部分推弦超出试听的 ±12 半音范围。");
        technique = pre ? (release ? "PreBendRelease" : "PreBend")
          : peak <= 2 ? (release ? "BendHalfRelease" : "BendHalf")
          : release ? "BendRelease" : vibrato ? "BendFullVibrato" : "BendFull";
      } else if (note.harmonicType !== HarmonicType.None) {
        technique = note.harmonicType === HarmonicType.Natural ? "NaturalHarmonic"
          : note.harmonicType === HarmonicType.Pinch ? "PinchHarmonic" : "ArtificialHarmonic";
      } else if (note.slideInType !== SlideInType.None) technique = "SlideIn";
      else if (note.slideOutType !== SlideOutType.None && !link) technique = "SlideOut";
      else if (!technique && note.isGhost) technique = "GhostNote";
      else if (!technique && group.some((beat) => beat.tap && beat.notes.includes(note))) technique = "Tap";
      const grace = graceFor.get(note);
      const hammer = grace?.hammerPullDestination ?? (note.isHammerPullDestination ? note : undefined);
      const graceLink = !grace ? undefined : grace.slideTarget || grace.slideOutType !== SlideOutType.None ? "Slide"
        : hammer ? (hammer.fret >= grace.fret ? "HammerOn" : "PullOff")
        : grace.tieDestination ? "Tie" : undefined;
      bar.Notes.push({
        Column: column, StringIndex: 6 - note.string, Fret: note.isDead ? "x" : String(note.fret),
        GraceFret: grace ? String(grace.fret) : undefined, GraceLink: graceLink,
        LinkToNext: link, Technique: technique,
        BendCurve: bends?.map((point) => ({ Position: point.offset / 60, Semitones: point.value / 2 })),
      });
    }
  }
  return bar;
}

// Ask the source parser to resolve musical jumps and nested repeats instead of
// guessing from the rendered bracket placement. Keep the notation unexpanded.
function originalPlaybackRoute(score: model.Score): number[] | undefined {
  let open = 0;
  let advanced = false;
  for (const bar of score.masterBars) {
    if (bar.isRepeatStart) {
      open++;
      if (open > 1) advanced = true;
    }
    if (bar.repeatCount > 1) open = Math.max(0, open - 1);
    if ((bar.directions?.size ?? 0) > 0 || bar.alternateEndings > 2 || bar.repeatGroup.closings.length > 1) advanced = true;
  }
  if (!advanced) return undefined;
  const generator = new midi.MidiFileGenerator(score, null, new midi.AlphaSynthMidiFileHandler(new midi.MidiFile()));
  const cache = generator.tickLookup;
  const add = cache.addMasterBar.bind(cache);
  cache.addMasterBar = (bar) => {
    if (cache.masterBars.length >= 4096) throw new Error("Guitar Pro 展开后超过 4096 小节，请先在原谱分段。");
    add(bar);
  };
  generator.generate();
  const order = cache.masterBars.map(({ masterBar }) => masterBar.index);
  if (!order.length || order.some((index) => !Number.isInteger(index) || index < 0 || index >= score.masterBars.length)) {
    throw new Error("Guitar Pro 的反复或跳转顺序无效。");
  }
  return order;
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
  const route = originalPlaybackRoute(score);
  const section: TabSection = {
    GpPlaybackOrder: route,
    GpRouteBarCount: route ? staff.bars.length : undefined,
    Title: staff.track.name.trim() || "吉他", TimeSignature: baseMeter, ColumnsPerBar: 8,
    OpenStringMidi: [...staff.tuning].reverse(), ShowRhythmStems: true,
    Bars: staff.bars.map((bar, index) => ({
      ...convertBar(bar, score.masterBars[index], baseMeter, warnings),
      GpRouteOrdinal: route ? index : undefined,
    })),
  };
  if (!section.Bars.some((bar) => bar.Notes.length)) throw new Error("该轨道没有可保留的 TAB 音符。");
  const scoreJson = {
    Title: score.title.trim() || name.replace(/\.[^.]+$/, ""), Artist: score.artist.trim(),
    Capo: staff.capo ? String(staff.capo) : "", Bpm: Math.round(score.tempo),
    Category: staff.track.playbackInfo.program >= 26 ? "电吉他solo" : "指弹", Lines: [], TabSections: [section],
  };
  return { bytes: new TextEncoder().encode(JSON.stringify(scoreJson)), warnings: [...warnings] };
}
