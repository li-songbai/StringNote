import type { ScorePaint } from "./score-paint";

export type Voicing = { id: string; frets: (number | null)[]; fingers: number[]; family?: string };
export type Voicings = Record<string, Voicing[]>;
export type CustomPaletteChord = {
  key: string;
  name: string;
  frets: (number | null)[] | null;
  fingers?: number[] | null;
};

export function combineCustomChords(
  libraryChords: CustomPaletteChord[],
  scoreChords?: CustomPaletteChord[],
): CustomPaletteChord[] {
  const merged = new Map<string, CustomPaletteChord>();
  for (const entry of libraryChords) {
    merged.set(`${entry.key.toLowerCase()}::${entry.name.toLowerCase()}`, entry);
  }
  for (const entry of scoreChords ?? []) {
    const id = `${entry.key.toLowerCase()}::${entry.name.toLowerCase()}`;
    const existing = merged.get(id);
    merged.set(id, {
      ...entry,
      frets: entry.frets ?? existing?.frets ?? null,
      fingers: entry.fingers ?? existing?.fingers ?? null,
    });
  }
  return [...merged.values()];
}

export function paletteKeyName(key: string) {
  const cleaned = key.trim().replaceAll("♯", "#").replaceAll("♭", "b").replace(/(?:大调|小调|调)$/, "");
  return /^[A-Ga-g][#b]?m?$/.test(cleaned) ? cleaned[0].toUpperCase() + cleaned.slice(1) : "C";
}

export function mergeCustomVoicings(base: Voicings, names: string[], palette: CustomPaletteChord[], key: string): Voicings {
  const result: Voicings = Object.assign(Object.create(null), base);
  for (const name of names) {
    const matches = palette.filter((entry) => entry.frets && entry.name.toLowerCase() === name.toLowerCase());
    if (!matches.length) continue;
    const shapes = matches.map((entry) => ({
      id: `custom:${entry.key}:${entry.name}`,
      frets: entry.frets!,
      fingers: entry.fingers?.length === 6 ? entry.fingers : [],
    }));
    const active = matches.findIndex((entry) => entry.key === key);
    const bundled = Object.hasOwn(base, name) ? base[name] : [];
    result[name] = active < 0
      ? [...bundled, ...shapes] : [shapes[active], ...bundled, ...shapes.filter((_, i) => i !== active)];
  }
  return result;
}

export function parsePaletteFrets(text: string): (number | null)[] | null {
  if (!text.trim()) return null;
  const tokens = text.trim().split(/[\s,，]+/);
  if (tokens.length !== 6 || tokens.some((token) => !/^(?:x|×|\d{1,2})$/i.test(token))) {
    throw new Error("请按六弦到一弦输入 6 个品位，静音用 x。");
  }
  const frets = tokens.map((token) => /^[x×]$/i.test(token) ? null : Number(token));
  if (frets.every((fret) => fret === null) || frets.some((fret) => fret !== null && fret > 36)) {
    throw new Error("至少保留一根发声弦，品位须在 0–36。");
  }
  return frets;
}

export function selectedVoicing(choices: Voicing[] | undefined, id?: string) {
  if (!Array.isArray(choices)) return;
  return choices.find((choice) => choice.id === id) ?? choices[0];
}

export function drawChordDiagram(ctx: ScorePaint, shape: Voicing, x: number, y: number, unit: number) {
  const high = Math.max(...shape.frets.map((fret) => fret ?? 0));
  const first = high <= 4 ? 1 : Math.min(...shape.frets.filter((fret): fret is number => fret !== null && fret > 0));
  const rows = Math.max(4, high - first + 1);
  const step = 4 * unit / rows;
  ctx.save();
  ctx.translate(x + 2 * unit, y + unit);
  ctx.textAlign = "center";
  ctx.font = `${unit * .9}px sans-serif`;
  ctx.lineWidth = Math.max(.7, unit / 12);
  ctx.strokeStyle = "#71717A";
  ctx.fillStyle = "#3F3F46";
  if (first > 1) ctx.fillText(String(first), -unit, step * .7);
  for (let row = 0; row <= rows; row++) {
    ctx.beginPath();
    ctx.moveTo(0, row * step);
    ctx.lineTo(5 * unit, row * step);
    ctx.stroke();
  }
  if (first === 1) ctx.fillRect(0, -unit * .12, 5 * unit, unit * .24);
  shape.frets.forEach((fret, index) => {
    const string = index * unit;
    ctx.beginPath();
    ctx.moveTo(string, 0);
    ctx.lineTo(string, rows * step);
    ctx.stroke();
    if (!fret) {
      ctx.fillStyle = "#3F3F46";
      ctx.fillText(fret === null ? "×" : "○", string, -unit * .2);
      return;
    }
    const center = (fret - first + .5) * step;
    ctx.fillStyle = "#236B46";
    ctx.beginPath();
    ctx.arc(string, center, Math.min(step, unit) * .44, 0, 2 * Math.PI);
    ctx.fill();
    if (shape.fingers[index]) {
      ctx.fillStyle = "#FFFFFF";
      ctx.font = `${Math.min(step, unit) * .72}px sans-serif`;
      ctx.fillText(String(shape.fingers[index]), string, center + Math.min(step, unit) * .24);
      ctx.font = `${unit * .9}px sans-serif`;
    }
  });
  ctx.restore();
}

const pitchNames = "C C# D D# E F F# G G# A A# B".split(" ");
function bassPitch(name: string) {
  const match = name.match(/(?:^|\/)([A-G])([#b]?)/g)?.at(-1)?.replace("/", "");
  return match ? (pitchNames.indexOf(match[0]) + (match[1] === "b" ? 11 : match[1] ? 1 : 0)) % 12 : -1;
}

export function chordAlternatives(name: string, before = "", after = "") {
  const match = /^([A-G][#b]?)(m?)(?:7|maj7|add9|sus[24])?(?:\/[A-G][#b]?)?$/.exec(name);
  if (!match) return [];
  const [, root, minor] = match;
  const triad = root + minor;
  const notes = root.includes("b") ? "C Db D Eb E F Gb G Ab A Bb B".split(" ") : pitchNames;
  const prev = bassPitch(before), next = bassPitch(after);
  const items = [minor ? 3 : 4, 7].map(interval => {
    const bass = (bassPitch(root) + interval) % 12;
    const steps = [(prev - bass + 12) % 12, (bass - next + 12) % 12];
    const walk = prev >= 0 && next >= 0 && steps.every(step => step === 1 || step === 2);
    return { name: triad + "/" + notes[bass], hint: walk ? [notes[prev], notes[bass], notes[next]].join(" → ") : notes[bass] + " 低音", walk };
  }).sort((a,b) => Number(b.walk) - Number(a.walk));
  for (const [symbol, hint] of [[triad, "基础三和弦"], [triad + "7", minor ? "小七" : "属七"],
    [triad + "add9", "加九音"], [root + "sus4", "挂四"], [minor ? root + "sus2" : root + "maj7", minor ? "挂二" : "大七"]]) {
    items.push({ name: symbol, hint, walk: false });
  }
  return items.filter(item => item.name !== name);
}
