import type { ScorePaint } from "./score-paint";
import { lightScorePalette, type ScorePalette } from "./score-palette";

export type Voicing = { id: string; frets: (number | null)[]; fingers: number[]; family?: string; suggestionOnly?: boolean };
export type Voicings = Record<string, Voicing[]>;
export type CustomPaletteChord = {
  key: string;
  name: string;
  frets: (number | null)[] | null;
  fingers?: number[] | null;
  suggestionOnly?: boolean;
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
      frets: entry.frets ?? (!existing?.suggestionOnly ? existing?.frets : null) ?? null,
      fingers: entry.fingers ?? (!existing?.suggestionOnly ? existing?.fingers : null) ?? null,
      suggestionOnly: false,
    });
  }
  return [...merged.values()];
}

export function paletteKeyName(key: string) {
  const stripped = key.trim().replaceAll("♯", "#").replaceAll("♭", "b").replace(/(?:大调|小调|调)$/, "").trim();
  const cleaned = normalizeNoteToken(stripped);
  return /^[A-Ga-g][#b]?m?$/.test(cleaned) ? cleaned[0].toUpperCase() + cleaned.slice(1) : "C";
}

export function mergeCustomVoicings(base: Voicings, names: string[], palette: CustomPaletteChord[], key: string): Voicings {
  const result: Voicings = Object.assign(Object.create(null), base);
  for (const name of names) {
    const matches = palette.filter((entry) => entry.frets && entry.name.toLowerCase() === name.toLowerCase());
    if (!matches.length) continue;
    const shapes = matches.map((entry) => ({
      id: (entry.suggestionOnly ? "suggested:" : "custom:") + entry.key + ":" + entry.name,
      frets: entry.frets!,
      fingers: entry.fingers?.length === 6 ? entry.fingers : [],
      suggestionOnly: entry.suggestionOnly,
    }));
    const active = matches.findIndex((entry) => entry.key === key && !entry.suggestionOnly);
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

export function pinnedVoicing(id?: string): Voicing | undefined {
  if (!id) return;
  const match = /^pinned:((?:x|0|[1-9]\d?)(?:-(?:x|0|[1-9]\d?)){5}):([0-4]{6})$/.exec(id);
  if (!match) return;
  const frets = match[1].split("-").map(f => f === "x" ? null : Number(f));
  if (!frets.some(f => f !== null) || frets.some(f => f !== null && f > 36)) return;
  return { id, frets, fingers: Array.from(match[2], (f, i) => (frets[i] ?? 0) > 0 ? Number(f) : 0) };
}

export function validVoicing(shape?: Voicing): shape is Voicing {
  return !!shape && shape.frets.length === 6 && shape.frets.some(f => f !== null)
    && shape.frets.every(f => f === null || (Number.isInteger(f) && f >= 0 && f <= 36));
}

export function selectedVoicing(choices: Voicing[] | undefined, id?: string) {
  const pinned = pinnedVoicing(id);
  if (pinned || !Array.isArray(choices)) return pinned;
  return choices.find(shape => shape.id === id && validVoicing(shape))
    ?? choices?.find(shape => !shape.suggestionOnly && validVoicing(shape));
}

export const chordOpenMidi = [40, 45, 50, 55, 59, 64] as const;

/** Lyric sheets traditionally have standard-tuned chord diagrams. Don't offer
 * standard-tuned guesses on sheets with explicit alternative tuning metadata. */
export function hasNonstandardChordTuning(score: { TabSections: { OpenStringMidi?: number[] | null }[]; Tuning?: unknown }): boolean {
  const nonstandard = (value: unknown) => Array.isArray(value) &&
    (value.length !== 6 || value.some((pitch, i) => pitch !== chordOpenMidi[i]));
  if (typeof score.Tuning === "string" && score.Tuning.trim() && !/^(?:standard|eadgbe)$/i.test(score.Tuning.trim())) return true;
  return nonstandard(score.Tuning) || score.TabSections.some(section => nonstandard(section.OpenStringMidi));
}

export function chordNotes(frets: (number | null)[], tuning: readonly number[] = chordOpenMidi): number[] {
  if (tuning.length !== 6 || frets.length !== 6) return [];
  return frets.flatMap((fret, i) => {
    if (fret === null || !Number.isInteger(fret) || fret < 0 || fret > 24) return [];
    const note = tuning[i] + fret;
    return Number.isInteger(note) && note >= 0 && note <= 127 ? [note] : [];
  });
}

export type BarreSpan = { fret: number; from: number; to: number; finger: number };

export function detectBarres(shape: Pick<Voicing, "frets" | "fingers">): BarreSpan[] {
  const spans: BarreSpan[] = [];
  const hasFingerNumbers = shape.fingers.some((finger) => finger > 0);
  if (hasFingerNumbers) {
    for (let finger = 1; finger <= 4; finger++) {
      const indices: number[] = [];
      for (let i = 0; i < 6; i++) {
        if (shape.fingers[i] === finger && (shape.frets[i] ?? 0) > 0) indices.push(i);
      }
      if (indices.length < 2) continue;
      const fret = Math.min(...indices.map((i) => shape.frets[i]!));
      const atFret = indices.filter((i) => shape.frets[i] === fret);
      if (atFret.length < 2) continue;
      const from = atFret[0];
      const to = atFret[atFret.length - 1];
      let valid = true;
      for (let s = from; s <= to; s++) {
        const f = shape.frets[s];
        if (f === null || f < fret) { valid = false; break; }
      }
      if (valid) spans.push({ fret, from, to, finger });
    }
    return spans;
  }
  const fretted = shape.frets.filter((f): f is number => f !== null && f > 0);
  if (fretted.length < 4) return spans;
  const minFret = Math.min(...fretted);
  const atMin: number[] = [];
  for (let i = 0; i < 6; i++) if (shape.frets[i] === minFret) atMin.push(i);
  if (atMin.length >= 3) {
    const from = atMin[0];
    const to = atMin[atMin.length - 1];
    let valid = true;
    for (let s = from; s <= to; s++) {
      const f = shape.frets[s];
      if (f === null || f < minFret) { valid = false; break; }
    }
    if (valid && (to === 5 || atMin.length >= 4)) spans.push({ fret: minFret, from, to, finger: 0 });
  }
  return spans;
}

export function drawChordDiagram(
  ctx: ScorePaint,
  shape: Voicing,
  x: number,
  y: number,
  unit: number,
  palette: ScorePalette = lightScorePalette,
) {
  const high = Math.max(...shape.frets.map((fret) => fret ?? 0));
  const first = high <= 4 ? 1 : Math.min(...shape.frets.filter((fret): fret is number => fret !== null && fret > 0));
  const rows = Math.max(4, high - first + 1);
  const step = 4 * unit / rows;
  const barres = detectBarres(shape);
  ctx.save();
  ctx.translate(x + 2 * unit, y + unit);
  ctx.textAlign = "center";
  ctx.lineWidth = Math.max(.7, unit / 12);
  ctx.strokeStyle = palette.staffLine;
  if (first > 1) {
    ctx.fillStyle = palette.secondary;
    ctx.font = `600 ${unit * .86}px sans-serif`;
    ctx.fillText(String(first), -unit, step * .68);
  }
  ctx.font = `${unit * .9}px sans-serif`;
  for (let row = 0; row <= rows; row++) {
    ctx.beginPath();
    ctx.moveTo(0, row * step);
    ctx.lineTo(5 * unit, row * step);
    ctx.stroke();
  }
  if (first === 1) {
    ctx.fillStyle = palette.secondary;
    ctx.fillRect(0, -unit * .13, 5 * unit, unit * .26);
  }
  for (let index = 0; index < 6; index++) {
    const string = index * unit;
    ctx.beginPath();
    ctx.moveTo(string, 0);
    ctx.lineTo(string, rows * step);
    ctx.stroke();
    const fret = shape.frets[index];
    if (!fret) {
      ctx.fillStyle = fret === null ? palette.muted : palette.accentText;
      ctx.fillText(fret === null ? "×" : "○", string, -unit * .34);
    }
  }
  const size = Math.min(step, unit);
  for (const barre of barres) {
    const center = (barre.fret - first + .5) * step;
    const barRadius = size * .38;
    const x1 = barre.from * unit;
    const x2 = barre.to * unit;
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(x1, center, barRadius, Math.PI * .5, Math.PI * 1.5);
    ctx.arc(x2, center, barRadius, -Math.PI * .5, Math.PI * .5);
    ctx.fill();
    if (barre.finger) {
      ctx.fillStyle = palette.onAccent;
      ctx.font = `${size * .68}px sans-serif`;
      ctx.fillText(String(barre.finger), (x1 + x2) / 2, center + size * .23);
      ctx.font = `${unit * .9}px sans-serif`;
    }
  }
  shape.frets.forEach((fret, index) => {
    if (!fret) return;
    if (barres.some((barre) => barre.fret === fret && index >= barre.from && index <= barre.to)) return;
    const string = index * unit;
    const center = (fret - first + .5) * step;
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(string, center, size * .44, 0, 2 * Math.PI);
    ctx.fill();
    if (shape.fingers[index]) {
      ctx.fillStyle = palette.onAccent;
      ctx.font = `${size * .72}px sans-serif`;
      ctx.fillText(String(shape.fingers[index]), string, center + size * .24);
      ctx.font = `${unit * .9}px sans-serif`;
    }
  });
  ctx.restore();
}

const pitchNames = "C C# D D# E F F# G G# A A# B".split(" ");
function normalizeNoteToken(raw: string): string {
  const clean = raw.trim().replaceAll("♯", "#").replaceAll("♭", "b");
  const prefix = /^(#([A-Ga-g])|b([A-G]))(.*)$/.exec(clean);
  if (!prefix) return clean;
  const letter = (prefix[2] ?? prefix[3]).toUpperCase();
  const accidental = clean[0] === "#" ? "#" : "b";
  return `${letter}${accidental}${prefix[4]}`;
}

function normalizeChordNotation(raw: string): string {
  const clean = raw.trim().replaceAll("♯", "#").replaceAll("♭", "b");
  const slash = clean.lastIndexOf("/");
  if (slash > 0) {
    const tail = clean.slice(slash + 1);
    if (/^(?:[A-Ga-g][#b]?|#[A-Ga-g]|b[A-G])$/.test(tail)) {
      return `${normalizeNoteToken(clean.slice(0, slash))}/${normalizeNoteToken(tail)}`;
    }
  }
  return normalizeNoteToken(clean);
}

function bassPitch(name: string) {
  const normalized = normalizeChordNotation(name);
  const match = normalized.match(/(?:^|\/)([A-G])([#b]?)/g)?.at(-1)?.replace("/", "");
  return match ? (pitchNames.indexOf(match[0]) + (match[1] === "b" ? 11 : match[1] ? 1 : 0)) % 12 : -1;
}

export function chordAlternatives(name: string, before = "", after = "") {
  const normalized = normalizeChordNotation(name);
  const halfDim = /^([A-G][#b]?)(?:m7b5|m7-5|ø7?)(?:\/[A-G][#b]?)?$/i.exec(normalized);
  if (halfDim) {
    const root = halfDim[1][0].toUpperCase() + halfDim[1].slice(1);
    const notes = root.includes("b") ? "C Db D Eb E F Gb G Ab A Bb B".split(" ") : pitchNames;
    const relMinor = notes[(bassPitch(root) + 3) % 12] + "m";
    return [
      { name: `${relMinor}/${root}`, hint: "同音关系转位", walk: false },
      { name: `${root}dim`, hint: "简化减三和弦", walk: false },
      { name: `${root}m7`, hint: "常规小七替代", walk: false },
    ].filter((item) => item.name.toLowerCase() !== normalized.toLowerCase());
  }
  const match = /^([A-G][#b]?)(m?)(?:7|maj7|9|maj9|11|maj11|13|maj13|add9|add11|add4|sus[24]?|[79]sus4|6(?:\/9)?|7-4)?(?:\/[A-G][#b]?)?$/i.exec(normalized);
  if (!match) return [];
  const root = match[1][0].toUpperCase() + match[1].slice(1);
  const minor = match[2].toLowerCase() === "m" ? "m" : "";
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
  return items.filter(item => item.name.toLowerCase() !== normalized.toLowerCase());
}
