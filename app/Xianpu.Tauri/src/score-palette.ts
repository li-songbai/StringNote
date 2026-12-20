export type ScorePalette = {
  /** Paper / canvas fill and fret-number knockout mask behind TAB strings. */
  paper: string;
  /** Primary text: song title, lyrics, fret numbers, rhythm stems, barlines. */
  ink: string;
  /** Secondary text: stacked alternate verses, TAB/time-signature labels, chord fret numbers. */
  secondary: string;
  /** Muted metadata: artist, details, page numbers, verse index numbers. */
  muted: string;
  /** TAB horizontal strings & chord diagram grid lines. */
  staffLine: string;
  /** Subtle structural dividers & rules. */
  divider: string;
  /** Primary brand accent: chord names, chord diagram dots, section titles, ties/slurs. */
  accent: string;
  /** Darker/softer accent for section heading text & inline diagram captions. */
  accentText: string;
  /** Soft pill fill behind section titles & TAB headings. */
  badgeFill: string;
  /** Repeat badge fill & white/dark contrast text inside filled pills. */
  repeatFill: string;
  onAccent: string;
  /** Soft reference-line pill fill and stacked-verse rail bar. */
  refFill: string;
  railFill: string;
  /** Subtle connector line from chord diagram to lyric anchor & underline accent. */
  connector: string;
  underline: string;
  /** Accent marks (`>`), percussion strikes, and high-visibility articulation cues. */
  emphasis: string;
};

export const lightScorePalette: ScorePalette = {
  paper: "#FFFFFF",
  ink: "#18181B",
  secondary: "#3F3F46",
  muted: "#71717A",
  staffLine: "#A2ABA3",
  divider: "#E4E4E7",
  accent: "#236B46",
  accentText: "#315C39",
  badgeFill: "#EAF3ED",
  repeatFill: "#2F6B48",
  onAccent: "#FFFFFF",
  refFill: "#E4E8E0",
  railFill: "#C7DFCE",
  connector: "#C4D8CB",
  underline: "#52866A",
  emphasis: "#BA4B14",
};

export const darkScorePalette: ScorePalette = {
  paper: "#181B1F",
  ink: "#E6EAE7",
  secondary: "#B4BDB7",
  muted: "#87928B",
  staffLine: "#4D5752",
  divider: "#2A302D",
  accent: "#52C98E",
  accentText: "#79DAA9",
  badgeFill: "#1A3326",
  repeatFill: "#27734D",
  onAccent: "#0D1A13",
  refFill: "#222925",
  railFill: "#2B5640",
  connector: "#2D4B3B",
  underline: "#49A878",
  emphasis: "#F59E0B",
};

export function scorePaletteForTheme(isDark: boolean): ScorePalette {
  return isDark ? darkScorePalette : lightScorePalette;
}
