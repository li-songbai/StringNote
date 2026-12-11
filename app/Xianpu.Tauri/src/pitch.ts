import { midiFrequency } from "./tunings";

type Biquad = [number, number, number, number, number];

function butterworth(rate: number, cutoff: number, highPass: boolean): Biquad {
  const omega = 2 * Math.PI * cutoff / rate;
  const cosine = Math.cos(omega);
  const alpha = Math.sin(omega) / Math.SQRT2;
  const base = (1 + (highPass ? cosine : -cosine)) / 2;
  return [base / (1 + alpha), (highPass ? -2 : 2) * base / (1 + alpha), base / (1 + alpha),
    -2 * cosine / (1 + alpha), (1 - alpha) / (1 + alpha)];
}

function filter(data: Float64Array, [b0, b1, b2, a1, a2]: Biquad) {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let index = 0; index < data.length; index++) {
    const x = data[index];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    data[index] = y;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
  }
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export type Pitch = { frequency: number; confidence: number; midi: number };

export function detectPitch(input: Float32Array, sampleRate: number, a4 = 440, targetMidi?: number): Pitch | null {
  if (input.length < 1024 || !Number.isFinite(sampleRate) || sampleRate < 8000 || !(a4 >= 410 && a4 <= 470)) return null;
  const target = targetMidi === undefined ? undefined : midiFrequency(targetMidi, a4);
  const minHz = target === undefined ? 55 : clamp(target / Math.SQRT2, 55, 960);
  const maxHz = target === undefined ? 1200 : clamp(target * Math.SQRT2, minHz * 1.25, 1200);
  const high = target === undefined ? 56 : clamp(target * 0.58, 52, 220);
  const low = target === undefined ? 1250 : clamp(target * 3.4, 480, 1450);

  // Filter before decimating so high harmonics do not alias into the guitar band.
  const dc = input.reduce((sum, sample) => sum + sample, 0) / input.length;
  const filtered = Float64Array.from(input, (sample) => sample - dc);
  filter(filtered, butterworth(sampleRate, high, true));
  filter(filtered, butterworth(sampleRate, low, false));
  const stride = Math.max(1, Math.floor(sampleRate / 12_000));
  const rate = sampleRate / stride;
  const skip = Math.min(Math.round(sampleRate * 0.014), Math.floor(input.length / 6));
  const length = Math.floor((input.length - skip) / stride);
  const clean = new Float64Array(length);
  let energy = 0;
  for (let index = 0; index < length; index++) {
    const sample = filtered[skip + index * stride];
    clean[index] = sample;
    energy += sample * sample;
  }
  if (energy / length < 0.008 ** 2) return null;

  const minLag = Math.max(2, Math.floor(rate / maxHz));
  const maxLag = Math.min(Math.floor(length / 2) - 2, Math.ceil(rate / minHz));
  if (maxLag <= minLag + 2) return null;
  const window = length - maxLag;
  const cmndf = new Float64Array(maxLag + 1);
  cmndf[0] = 1;
  let running = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    let difference = 0;
    for (let index = 0; index < window; index++) {
      const delta = clean[index] - clean[index + lag];
      difference += delta * delta;
    }
    running += difference;
    cmndf[lag] = running > 1e-12 ? difference * lag / running : 1;
  }

  let best = minLag;
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (cmndf[lag] < cmndf[best]) best = lag;
    if (cmndf[lag] < 0.15) {
      while (lag < maxLag && cmndf[lag + 1] < cmndf[lag]) lag++;
      best = lag;
      break;
    }
  }
  if (cmndf[best] > 0.26) return null;
  for (const multiple of [2, 3]) {
    const center = best * multiple;
    if (center > maxLag - 2) break;
    const spread = Math.max(2, multiple);
    let candidate = center;
    for (let lag = Math.max(minLag, center - spread); lag <= Math.min(maxLag, center + spread); lag++) {
      if (cmndf[lag] < cmndf[candidate]) candidate = lag;
    }
    const original = cmndf[best];
    const subharmonic = cmndf[candidate];
    if (subharmonic < 0.22 && ((subharmonic < original * 0.72 && original - subharmonic >= 0.015)
        || (original > 0.06 && subharmonic < original - 0.025))) {
      best = candidate;
      break;
    }
  }
  let period = best;
  if (best > minLag && best < maxLag) {
    const left = cmndf[best - 1];
    const right = cmndf[best + 1];
    const denominator = 2 * (left - 2 * cmndf[best] + right);
    if (Math.abs(denominator) > 1e-12) period += clamp((left - right) / denominator, -0.5, 0.5);
  }
  const frequency = rate / period;
  if (!Number.isFinite(frequency) || frequency < minHz * 0.92 || frequency > maxHz * 1.08) return null;
  return { frequency, midi: 69 + 12 * Math.log2(frequency / a4), confidence: 1 - cmndf[best] };
}

export function targetPitch(pitch: Pitch, strings: number[] | undefined, locked: number | null) {
  const string = strings ? locked ?? strings.reduce((best, midi, index) =>
    Math.abs(midi - pitch.midi) < Math.abs(strings[best] - pitch.midi) ? index : best, 0) : null;
  const midi = string !== null && strings ? strings[string] : Math.round(pitch.midi);
  return { midi, string, cents: (pitch.midi - midi) * 100 };
}
