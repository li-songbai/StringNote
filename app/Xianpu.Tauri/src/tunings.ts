export const guitarTunings = {
  standard: { label: "标准调弦", midi: [40, 45, 50, 55, 59, 64] },
  eb: { label: "降半音", midi: [39, 44, 49, 54, 58, 63] },
  d_std: { label: "降全音", midi: [38, 43, 48, 53, 57, 62] },
  drop_d: { label: "Drop D", midi: [38, 45, 50, 55, 59, 64] },
  drop_c: { label: "Drop C", midi: [36, 43, 48, 53, 57, 62] },
  open_d: { label: "Open D", midi: [38, 45, 50, 54, 57, 62] },
  open_g: { label: "Open G", midi: [38, 43, 50, 55, 59, 62] },
  dadgad: { label: "DADGAD", midi: [38, 45, 50, 55, 57, 62] },
  facgce: { label: "FACGCE", midi: [41, 45, 48, 55, 60, 64] },
};

export function midiFrequency(midi: number, a4: number) {
  return a4 * 2 ** ((midi - 69) / 12);
}

export function noteName(midi: number) {
  const names = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
  return `${names[(midi % 12 + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

export function noteNameForKey(midi: number, keyRoot: number) {
  const flatKey = keyRoot === 1 || keyRoot === 3 || keyRoot === 5 || keyRoot === 8 || keyRoot === 10;
  if (!flatKey) return noteName(midi);
  const names = ["C", "D♭", "D", "E♭", "E", "F", "G♭", "G", "A♭", "A", "B♭", "B"];
  return `${names[(midi % 12 + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}
