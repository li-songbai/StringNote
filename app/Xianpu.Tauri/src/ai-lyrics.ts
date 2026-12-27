import { fitsSingleLyricRow, layoutScore, type Chord, type Line, type Score } from "./score";

const horizontal = /^[ \t\u3000]+$/u;
const cjk = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u;
const cjkEdge = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3001-\u303F\uFF01-\uFF60]$/u;
export const isChordToken = (token: string) => /^(?:[A-Ga-g]|[#♯][A-Ga-g]|[b♭][A-G])/.test(token.trim());

function compact(input: string) {
  const tokens = input.match(/[ \t\u3000]+|[^ \t\u3000]/gu) ?? [];
  const offsets = new Uint32Array(input.length + 1);
  let joined = 0;
  let spaced = 0;
  let run = 0;
  let longest = 0;
  let previous = "";
  let gap = "";
  for (const token of tokens) {
    if (horizontal.test(token)) {
      gap = token;
      continue;
    }
    if (cjk.test(previous) && cjk.test(token) && gap.length === 1) {
      spaced++;
      longest = Math.max(longest, ++run);
    } else {
      if (cjk.test(previous) && cjk.test(token) && gap.length === 0) joined++;
      run = 0;
    }
    previous = token;
    gap = "";
  }
  const perCharacter = spaced >= 2 && (longest >= 2 || spaced >= joined);
  let result = "";
  let cursor = 0;
  for (const [index, token] of tokens.entries()) {
    const whitespace = horizontal.test(token);
    let value = token;
    if (whitespace) {
      if (index === tokens.length - 1) value = "";
      else if (index === 0) value = token.replaceAll("\u3000", " ");
      else if (perCharacter && token.length === 1 && cjkEdge.test(tokens[index - 1]) && cjkEdge.test(tokens[index + 1])) value = "";
      else value = " ";
    }
    for (let unit = 0; unit < token.length; unit++) {
      offsets[cursor + unit] = result.length + (value.length === token.length ? unit : 0);
    }
    cursor += token.length;
    result += value;
  }
  offsets[input.length] = result.length;
  return { text: result, offsets };
}

export function compactAiLyrics(rawMain: string, main: string, alternatives: string[], chords: Chord[]) {
  const plain = compact(main);
  const anchors = new Map<number, Chord>();
  const sorted = chords.map((chord) => ({ ...chord, Position: plain.offsets[chord.Position] }))
    .sort((left, right) => left.Position - right.Position || Number(right.BeforeChar) - Number(left.BeforeChar));
  for (const chord of sorted) {
    const anchor = chord.Position * 2 + Number(!chord.BeforeChar);
    if (!anchors.has(anchor)) anchors.set(anchor, chord);
  }
  const inline = [...rawMain.matchAll(/\[\^?([^\[\]\r\n]+)\]/g)].some((match) => isChordToken(match[1]));
  const alt = alternatives.map((line) => {
    let clean = line.replace(/\[\^?([^\[\]\r\n]+)\]/g, (tag, token: string) => isChordToken(token) ? "" : tag)
      .replace(/[\r\n]/g, "");
    if (inline && !/^[ \t\u3000]/.test(main) && rawMain.trimStart().startsWith("[")) clean = clean.trimStart();
    if (inline && !/[ \t\u3000]{2,}/.test(main)) {
      clean = clean.replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[ \t\u3000]{2,}(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu, "$1");
    }
    return compact(clean).text;
  });
  return { Text: plain.text, AltLyrics: alt, Chords: [...anchors.values()] };
}

export function fitAiVocalPhrases(score: Score, boundaries: Set<Line>, canvas: HTMLCanvasElement,
  acceptJoins?: (joins: { index: number; separator: string }[]) => void) {
  const context = canvas.getContext("2d");
  if (!context || score.Lines.length < 2) return 0;
  const base = layoutScore(canvas, score);
  const draft = { ...score, Lines: [...score.Lines], TabSections: score.TabSections.map((section) => ({ ...section })) };
  const starts = new Set(boundaries);
  for (const section of draft.TabSections) {
    if (section.Kind === "Interlude" || section.Kind === 1) {
      const next = draft.Lines[(section.InsertAfterLineIndex ?? 0) + 1];
      if (next) starts.add(next);
    }
  }
  const joins: { index: number; separator: string }[] = [];
  for (let index = 0; index + 1 < draft.Lines.length;) {
    const [left, right] = [draft.Lines[index], draft.Lines[index + 1]];
    if (starts.has(right) || left.IsReferenceLine || right.IsReferenceLine || right.PartTitle?.trim()
      || (right.RepeatCount ?? 1) > 1 || !/[\p{L}\p{N}]/u.test(left.Text) || !/[\p{L}\p{N}]/u.test(right.Text)
      || left.AltLyrics.length !== right.AltLyrics.length || /^\s/.test(right.Text)
      || right.AltLyrics.some((text) => !text.trim() || /^\s/.test(text))
      || left.AltLyrics.some((text) => text.length !== left.Text.length)) {
      index++;
      continue;
    }
    const endAnchor = left.Chords.some((chord) => chord.Position === left.Text.length);
    const pickup = right.Chords.some((chord) => chord.Position === 0 && chord.BeforeChar);
    const separator = endAnchor && pickup ? "  " : /[，。！？；、]$/u.test(left.Text) ? "" : " ";
    const offset = left.Text.length + separator.length;
    const merged = {
      ...left,
      Text: left.Text + separator + right.Text,
      AltLyrics: left.AltLyrics.map((verse, slot) => verse + separator + right.AltLyrics[slot]),
      Chords: [...left.Chords, ...right.Chords.map((chord) => ({ ...chord, Position: chord.Position + offset }))],
    };
    if (!fitsSingleLyricRow(context, merged)) {
      index++;
      continue;
    }
    draft.Lines.splice(index, 2, merged);
    for (const section of draft.TabSections) {
      if (section.InsertAfterLineIndex !== undefined && section.InsertAfterLineIndex > index) section.InsertAfterLineIndex--;
    }
    joins.push({ index, separator });
  }
  if (!joins.length) return 0;
  const fitted = layoutScore(canvas, draft);
  if (fitted.continuousHeight > base.continuousHeight || fitted.pages.length > base.pages.length) return 0;
  score.Lines = draft.Lines;
  score.TabSections = draft.TabSections;
  acceptJoins?.(joins);
  return joins.length;
}

export function planWrittenLyricsCompaction(score: Score, canvas: HTMLCanvasElement) {
  const compacted = score.Lines.map((line) => {
    if (line.IsReferenceLine) return line;
    const main = compact(line.Text);
    const seen = new Set<number>();
    const Chords = line.Chords.flatMap((chord) => {
      const Position = main.offsets[chord.Position] ?? main.text.length;
      const key = Position * 2 + Number(chord.BeforeChar);
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ ...chord, Position }];
    });
    return { ...line, Text: main.text, AltLyrics: line.AltLyrics.map((verse) => compact(verse).text), Chords };
  });
  const rows = compacted.map((line) => ({ text: line.Text, alternate: line.AltLyrics }));
  const draft = { ...score, Lines: compacted };
  let joins: { index: number; separator: string }[] = [];
  fitAiVocalPhrases(draft, new Set(), canvas, (accepted) => { joins = accepted; });
  return { kind: "compactLayout" as const, rows, joins };
}
