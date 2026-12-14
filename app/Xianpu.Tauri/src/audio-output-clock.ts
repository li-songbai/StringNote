/** Estimate the audio frame reaching the output device now.
 * The Web Audio scheduling clock is not the speaker clock:
 * https://www.w3.org/TR/webaudio/#dom-audiocontext-getoutputtimestamp
 */
export function audibleAudioTime(
  renderTime: number,
  performanceNow: number,
  timestamp?: AudioTimestamp,
  baseLatency = 0,
  outputLatency = 0,
): number {
  const age = timestamp?.performanceTime === undefined ? Infinity : performanceNow - timestamp.performanceTime;
  const position = timestamp?.contextTime;
  if (position !== undefined && Number.isFinite(position) && position >= 0 &&
    (timestamp?.performanceTime ?? 0) > 0 && age >= -20 && age < 1000) {
    return Math.max(0, Math.min(renderTime, position + age / 1000));
  }
  const latency = (value: number) => Number.isFinite(value) && value > 0 ? value : 0;
  return Math.max(0, renderTime - latency(baseLatency) - latency(outputLatency));
}

export function metronomeBeatIndex(elapsedMs: number, bpm: number, beats: number) {
  const period = (60_000 / Math.max(30, bpm)) * (beats === 6 ? 0.5 : 1);
  return Math.floor(Math.max(0, elapsedMs) / period) % Math.max(2, beats);
}

/** Workout time is measured on the audible timeline, not during loading or pickup. */
export function drillElapsedSeconds(audible: number, firstNote: number | undefined, end?: number) {
  if (firstNote === undefined) return 0;
  return Math.max(0, Math.min(end ?? Infinity, audible) - firstNote);
}

/** Small scheduling headroom, with an explicit optional four-quarter-note pickup. */
export function drillStartTimes(renderTime: number, bpm: number, countIn: boolean) {
  const origin = renderTime + 0.025;
  const beatDuration = 60 / bpm;
  const countBeats = countIn ? Array.from({ length: 4 }, (_, beat) => origin + beat * beatDuration) : [];
  return { origin, countBeats, firstNote: origin + countBeats.length * beatDuration };
}
