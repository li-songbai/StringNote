import { tabPromptRules } from "./ai-score";
import { guitarTunings, noteName } from "./tunings";

export type ArrangementSource = {
  title: string; artist: string; concertKey: string; playedKey: string; capo: number; bpm: number; chords: string[];
};

export const guitaristPresets = {
  "John Mayer": "Blues-Pop，双音滑音、拇指低音与细腻蓝调推弦揉弦",
  "David Gilmour": "氛围空间感、留白与歌唱性长推弦",
  "Slash": "旋律摇滚、五声音阶与高音区情绪推进",
  "Mateus Asato": "现代流行与 Neo-Soul，双音旋律、开放声部与连奏",
  "B.B. King / SRV": "布鲁斯微推、揉弦、问答式留白",
  "华语／日系流行主音": "贴合人声、干净的旋律加花与间奏",
};

export type ArrangementOptions = {
  song: string; reference: string; tuning: keyof typeof guitarTunings;
  key: string; minFret: number; maxFret: number; direct: boolean; source?: ArrangementSource;
};

function fretboard(key: string, tuning: number[], minFret: number, maxFret: number) {
  const match = /^([a-g])([#♯b♭]?)(m?)$/i.exec(key.trim());
  if (!match) return "";
  const roots = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const root = roots[match[1].toUpperCase() as keyof typeof roots];
  const tonic = (root + (["#", "♯"].includes(match[2]) ? 1 : ["b", "♭"].includes(match[2]) ? -1 : 0) + 12) % 12;
  const minor = !!match[3];
  const steps = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const degrees = minor ? ["1", "2", "♭3", "4", "5", "♭6", "♭7"] : ["1", "2", "3", "4", "5", "6", "7"];
  return ["指板参考（按当前调性与调弦列出音阶音，离调和弦可使用表外音）",
    ...tuning.slice(2).reverse().map((open, string) => {
      const positions = [];
      for (let fret = minFret; fret <= maxFret; fret++) {
        const note = open + fret;
        const degree = steps.indexOf((note - tonic + 120) % 12);
        if (degree >= 0) positions.push(`${fret}品=${noteName(note)}(${degrees[degree]})`);
      }
      return `${string + 1}弦：${positions.join("、")}`;
    }),
  ].join("\n");
}

export function arrangementPrompt(options: ArrangementOptions) {
  const { source, tuning, direct } = options;
  const reference = options.reference.trim();
  const cue = Object.hasOwn(guitaristPresets, reference) ? guitaristPresets[reference as keyof typeof guitaristPresets] : "";
  const key = options.key.trim() || source?.concertKey || "";
  const song = options.song.trim() || source?.title || "";
  const lo = options.minFret;
  const hi = options.maxFret;
  const validRange = Number.isInteger(lo) && Number.isInteger(hi) && lo >= 0 && hi <= 24 && lo <= hi;
  const context = source && {
    曲名: source.title, 原唱: source.artist, 实际调性: source.concertKey,
    指法调: source.playedKey, 变调夹品位: source.capo, BPM: source.bpm || undefined,
    实际音高和弦进行: source.chords,
  };
  const example = {
    mode: "electric_solo", title: song ? `${song}（电吉他编排）` : "曲名（电吉他编排）",
    artist: source?.artist ?? "", originalKey: key, selectedKey: key, capo: "", bpm: source?.bpm || 80, tuning,
    sections: [{
      kind: "interlude", title: "主奏段", time: "4/4", cols: 8,
      bars: [{ chords: [[0, source?.chords[0] ?? "C"]], notes: [[0, 3, "5s7"], [2, 2, "8", "b~"]],
        metas: [{ col: 2, dur: "4", accent: true }] }],
    }],
  };
  return [
    "请为我提供的歌曲创作一段可演奏的电吉他六线谱，可参考歌名、原谱图片或下方和弦进行。以原曲情绪与和声为准，创作自己的乐句。",
    song ? `歌曲线索：${song}` : "",
    reference ? `演奏语汇参考：${reference}${cue ? `（${cue}）` : ""}。参考呼吸、技巧和音色处理。`
      : "演奏语汇不限，可推荐一两种适合这首歌的方向。",
    context ? `已附带当前曲谱的和声信息（和弦已换算为实际音高）：\n${JSON.stringify(context, null, 2)}` : "",
    `调弦：${guitarTunings[tuning].label}（tuning: "${tuning}"）。默认不夹变调夹。`,
    validRange ? `优先在 ${lo}–${hi} 品，必要时可移动到相邻把位。\n${fretboard(key, guitarTunings[tuning].midi, lo, hi)}` : "",
    direct ? "我已选择直接出谱。请根据现有线索决定风格与难度，并按下方约定输出。"
      : "第一阶段（暂不输出 JSON）：先核对调性、段落、核心和声和情绪线索；可核实来源时说明原曲信息。请询问目标段落、情绪推进、难度／把位及大致小节数，等我确认。若我回复「直接出谱」，进入第二阶段。",
    "第二阶段：仅返回一个完整 JSON 对象，结构如下。示例中的音符和和弦只演示格式。每小节 chords 记录原曲实际和弦所在的拍位，留出呼吸并检查品位跨度、连音走向与节奏。前奏、间奏、尾奏的 kind 分别为 intro、interlude、outro。",
    JSON.stringify(example, null, 2),
    ...tabPromptRules,
  ].filter(Boolean).join("\n\n");
}

