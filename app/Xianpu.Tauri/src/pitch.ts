import { midiFrequency } from "./tunings";

type Biquad = [number, number, number, number, number];

function butterworth(rate: number, cutoff: number, highPass: boolean): Biquad {
  const safeCutoff = clamp(cutoff, 20, rate * 0.45);
  const omega = (2 * Math.PI * safeCutoff) / rate;
  const cosine = Math.cos(omega);
  const alpha = Math.sin(omega) / Math.SQRT2;
  const base = (1 + (highPass ? cosine : -cosine)) / 2;
  return [
    base / (1 + alpha),
    ((highPass ? -2 : 2) * base) / (1 + alpha),
    base / (1 + alpha),
    (-2 * cosine) / (1 + alpha),
    (1 - alpha) / (1 + alpha),
  ];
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

const FFT_SIZE = 4096;
const fftRe = new Float64Array(FFT_SIZE);
const fftIm = new Float64Array(FFT_SIZE);
const fftMag = new Float64Array(FFT_SIZE / 2);

function fftInPlace(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextRe;
      }
    }
  }
}

/** Only returns genuine local spectral peaks near `hz`, ignoring falling skirts of nearby tones. */
function localPeakNear(mag: Float64Array, rate: number, hz: number, toleranceRatio = 0.028): number {
  const maxBin = mag.length - 2;
  const center = (hz * FFT_SIZE) / rate;
  if (center < 2 || center >= maxBin) return 0;
  const radius = Math.max(1, Math.ceil(center * toleranceRatio));
  const lo = Math.max(2, Math.floor(center) - radius);
  const hi = Math.min(maxBin, Math.ceil(center) + radius);
  let peak = 0;
  for (let b = lo; b <= hi; b++) {
    const v = mag[b];
    if (v > peak && v >= mag[b - 1] && v >= mag[b + 1]) {
      peak = v;
    }
  }
  return peak;
}

/**
 * Stage 1: Zero-padded FFT Harmonic Comb estimator.
 * Separates a real string's multi-harmonic series (e.g. 2nd string B3 = 247/494/741/988 Hz)
 * from lone acoustic body resonance (~100-120 Hz) or AC mains hum (50/100 Hz), and avoids
 * both octave-up errors on weak-fundamental bass strings and octave-down errors on B3.
 */
function estimateFundamentalSpectral(
  clean: Float64Array,
  rate: number,
  minHz: number,
  maxHz: number,
): number | null {
  const count = Math.min(clean.length, 1536);
  const offset = clean.length - count;
  fftRe.fill(0);
  fftIm.fill(0);
  const wScale = (2 * Math.PI) / Math.max(1, count - 1);
  for (let i = 0; i < count; i++) {
    fftRe[i] = clean[offset + i] * (0.5 - 0.5 * Math.cos(wScale * i));
  }
  fftInPlace(fftRe, fftIm);

  const loBin = Math.max(1, Math.floor((minHz * FFT_SIZE) / rate));
  const hiBin = Math.min(fftMag.length - 1, Math.ceil((2600 * FFT_SIZE) / rate));
  let maxPeak = 0;
  let sumMag = 0;
  for (let b = 0; b <= hiBin; b++) {
    const m = Math.hypot(fftRe[b], fftIm[b]);
    fftMag[b] = m;
    if (b >= loBin) {
      if (m > maxPeak) maxPeak = m;
      sumMag += m;
    }
  }
  const avgMag = sumMag / Math.max(1, hiBin - loBin + 1);
  // Reject broadband noise (white/pink noise has very low peak-to-mean spectral ratio).
  if (maxPeak < 1e-9 || maxPeak / (avgMag + 1e-12) < 5.5) return null;

  const weights = [1.0, 0.88, 0.76, 0.62, 0.48, 0.36];
  const stepFactor = Math.pow(2, 1 / 48); // 25 cents per step
  let bestHz = 0;
  let bestScore = 0;

  for (let hz = minHz; hz <= maxHz; hz *= stepFactor) {
    let h1 = 0;
    let h2 = 0;
    let h3 = 0;
    let h4 = 0;
    let h5 = 0;
    let oddSum = 0;
    let evenSum = 0;
    let score = 0;
    for (let k = 1; k <= weights.length; k++) {
      const f = hz * k;
      if (f > 2500) break;
      const m = localPeakNear(fftMag, rate, f) / maxPeak;
      if (k === 1) h1 = m;
      else if (k === 2) h2 = m;
      else if (k === 3) h3 = m;
      else if (k === 4) h4 = m;
      else if (k === 5) h5 = m;
      if (k % 2 === 1) oddSum += m;
      else evenSum += m;
      score += weights[k - 1] * m;
    }
    // A real guitar fundamental must carry real energy in its 1st or 2nd harmonic — never purely
    // in 4th/6th harmonics left over after muting (which otherwise synthesize a phantom subharmonic).
    if (h1 + h2 < 0.3 || (hz > 180 && h1 < 0.15)) {
      continue;
    }
    // Reject fake 1/2 subharmonics (e.g. B2 = 123.5 Hz when real string is B3 = 246.9 Hz):
    // a fake subharmonic has strong even peaks (2f, 4f) while odd peaks (f, 3f, 5f) are absent/weak.
    const missingUpperOdds = h2 > 0.15 && h3 < h2 * 0.16 && (h4 < 0.12 || h5 < h4 * 0.2);
    if (
      (h2 > 0.15 && h1 < h2 * 0.45 && h3 < h2 * 0.28 && oddSum < evenSum * 0.45)
      || (missingUpperOdds && h1 < h2 * 0.75)
    ) {
      score *= 0.22;
    }
    // Reject fake 1/3 subharmonics: 3f is huge while f and 2f are both weak.
    if (h3 > 0.2 && h1 < h3 * 0.35 && h2 < h3 * 0.35) {
      score *= 0.22;
    }
    // Slight preference for genuine multi-harmonic guitar strings over a lone low-frequency thump.
    const upperHarmonics = score - h1;
    if (hz < 170 && upperHarmonics < h1 * 0.18) {
      score *= 0.72;
    }
    if (score > bestScore) {
      bestScore = score;
      bestHz = hz;
    }
  }

  if (bestHz <= 0 || bestScore < 0.45) return null;

  // Fine local search (±35 cents in 2.5-cent steps) around the winning comb candidate.
  let refinedHz = bestHz;
  let refinedScore = bestScore;
  const fineStart = clamp(bestHz * 0.98, minHz, maxHz);
  const fineEnd = clamp(bestHz * 1.02, minHz, maxHz);
  const fineStep = Math.pow(2, 1 / 480);
  for (let hz = fineStart; hz <= fineEnd; hz *= fineStep) {
    let score = 0;
    for (let k = 1; k <= weights.length; k++) {
      const f = hz * k;
      if (f > 2500) break;
      score += weights[k - 1] * (localPeakNear(fftMag, rate, f, 0.015) / maxPeak);
    }
    if (score > refinedScore) {
      refinedScore = score;
      refinedHz = hz;
    }
  }
  return refinedHz;
}

/** RMS energy of the newest `tailSeconds` slice for fast attack/mute envelope tracking. */
export function recentSignalRms(input: Float32Array, sampleRate: number, tailSeconds = 0.035): number {
  if (!input.length || !Number.isFinite(sampleRate) || sampleRate < 8000) return 0;
  const count = Math.min(input.length, Math.max(64, Math.round(sampleRate * tailSeconds)));
  const start = input.length - count;
  let mean = 0;
  for (let i = start; i < input.length; i++) mean += input[i];
  mean /= count;
  let energy = 0;
  for (let i = start; i < input.length; i++) {
    const s = input[i] - mean;
    energy += s * s;
  }
  const rms = Math.sqrt(energy / count);
  return Number.isFinite(rms) ? rms : 0;
}

/** Normalized microphone signal level (0..1) mapped logarithmically from -56 dBFS to -12 dBFS. */
export function signalLevel(input: Float32Array, sampleRate = 48_000): number {
  const rms = recentSignalRms(input, sampleRate, 0.045);
  if (rms <= 1e-6) return 0;
  const db = 20 * Math.log10(rms);
  return clamp((db + 56) / 44, 0, 1);
}

export type PitchBounds = { minMidi?: number; maxMidi?: number };
export type Pitch = { frequency: number; confidence: number; midi: number; rms: number };

export function detectPitch(
  input: Float32Array,
  sampleRate: number,
  a4 = 440,
  targetMidi?: number,
  bounds?: PitchBounds,
): Pitch | null {
  if (input.length < 1024 || !Number.isFinite(sampleRate) || sampleRate < 8000 || !(a4 >= 410 && a4 <= 470)) return null;
  const target = targetMidi === undefined ? undefined : midiFrequency(targetMidi, a4);
  const boundMinHz = bounds?.minMidi === undefined ? 58 : clamp(midiFrequency(bounds.minMidi, a4), 52, 900);
  const boundMaxHz = bounds?.maxMidi === undefined ? 1200 : clamp(midiFrequency(bounds.maxMidi, a4), boundMinHz * 1.25, 1200);
  const minHz = target === undefined ? boundMinHz : clamp(target / Math.SQRT2, 55, 960);
  const maxHz = target === undefined ? boundMaxHz : clamp(target * Math.SQRT2, minHz * 1.25, 1200);
  const preHigh = target === undefined ? clamp(minHz * 0.85, 48, 220) : clamp(target * 0.58, 48, 220);
  const preLow = target === undefined ? 2600 : clamp(target * 5.2, 680, 2800);

  // Anti-alias filter before decimating to ~12 kHz while keeping upper guitar harmonics intact.
  let dc = 0;
  for (let i = 0; i < input.length; i++) dc += input[i];
  dc /= input.length;
  const filtered = new Float64Array(input.length);
  for (let i = 0; i < input.length; i++) filtered[i] = input[i] - dc;
  filter(filtered, butterworth(sampleRate, preHigh, true));
  filter(filtered, butterworth(sampleRate, preLow, false));

  const stride = Math.max(1, Math.floor(sampleRate / 12_000));
  const rate = sampleRate / stride;
  const skip = Math.min(Math.round(sampleRate * 0.014), Math.floor(input.length / 6));
  const length = Math.floor((input.length - skip) / stride);
  if (length < 256) return null;
  const clean = new Float64Array(length);
  for (let index = 0; index < length; index++) {
    clean[index] = filtered[skip + index * stride];
  }

  // Gate on the newest ~90ms slice so silence or very low room hum returns null immediately.
  const rmsWindow = Math.min(length, Math.round(rate * 0.095));
  let energy = 0;
  for (let i = length - rmsWindow; i < length; i++) {
    const s = clean[i];
    energy += s * s;
  }
  const rms = Math.sqrt(energy / rmsWindow);
  if (rms < 0.0038) return null;

  // Stage 1: Identify true fundamental frequency via FFT Harmonic Comb.
  const estHz = estimateFundamentalSpectral(clean, rate, minHz, maxHz);
  if (estHz === null) return null;

  // Stage 2: Bandpass-isolate the detected string with a 4th-order HPF (-24 dB/oct) below 0.72*f0
  // to strip out-of-band ~100-120 Hz body thump / mains hum, then measure exact period via NSDF.
  const isolated = new Float64Array(clean);
  const isoHp = butterworth(rate, clamp(estHz * 0.72, 48, 900), true);
  filter(isolated, isoHp);
  filter(isolated, isoHp);
  filter(isolated, butterworth(rate, clamp(estHz * 4.2, 420, 2600), false));

  const isoSkip = Math.min(Math.round(rate * 0.015), Math.floor(length / 6));
  const lagLo = Math.max(2, Math.floor(rate / (estHz * 1.14)));
  const lagHi = Math.min(Math.floor((length - isoSkip) / 2) - 2, Math.ceil(rate / (estHz * 0.88)));
  if (lagHi <= lagLo + 1) return null;

  const usable = length - isoSkip;
  // Bass strings (<150 Hz, especially 5th string A2 near the guitar body's A0 resonance) benefit
  // from a longer ~120ms correlation window (~13 cycles) to average out cavity-coupling beating.
  const targetWindowSec = estHz < 150 ? 0.12 : 0.085;
  const window = Math.min(usable - lagHi, Math.max(lagHi * 2, Math.round(rate * targetWindowSec)));
  const start = length - lagHi - window;
  if (start < isoSkip || window < 32) return null;

  const count = lagHi - lagLo + 1;
  const nsdf = new Float64Array(count);
  let bestOffset = 0;
  let bestVal = -2;
  for (let lag = lagLo; lag <= lagHi; lag++) {
    let acf = 0;
    let norm = 0;
    for (let i = 0; i < window; i++) {
      const a = isolated[start + i];
      const b = isolated[start + i + lag];
      acf += a * b;
      norm += a * a + b * b;
    }
    const val = norm > 1e-12 ? (2 * acf) / norm : 0;
    const idx = lag - lagLo;
    nsdf[idx] = val;
    if (val > bestVal) {
      bestVal = val;
      bestOffset = idx;
    }
  }

  const minConfidence = rms < 0.01 ? 0.8 : 0.72;
  if (bestVal < minConfidence) return null;

  let period = lagLo + bestOffset;
  if (bestOffset > 0 && bestOffset < count - 1) {
    const left = nsdf[bestOffset - 1];
    const center = nsdf[bestOffset];
    const right = nsdf[bestOffset + 1];
    const denominator = 2 * (left - 2 * center + right);
    if (Math.abs(denominator) > 1e-12) {
      period += clamp((left - right) / denominator, -0.5, 0.5);
    }
  }

  const frequency = rate / period;
  if (!Number.isFinite(frequency) || frequency < minHz * 0.92 || frequency > maxHz * 1.08) return null;
  return { frequency, midi: 69 + 12 * Math.log2(frequency / a4), confidence: bestVal, rms };
}

export type TargetPitch = {
  midi: number;
  detectedMidi: number;
  string: number | null;
  cents: number;
};

export function targetPitch(
  pitch: Pitch,
  strings: number[] | undefined,
  locked: number | null,
  previousString: number | null = null,
): TargetPitch {
  let string: number | null = null;
  if (strings && strings.length > 0) {
    if (locked !== null && locked >= 0 && locked < strings.length) {
      string = locked;
    } else {
      let closest = 0;
      let closestDist = Math.abs(strings[0] - pitch.midi);
      for (let i = 1; i < strings.length; i++) {
        const dist = Math.abs(strings[i] - pitch.midi);
        if (dist < closestDist) {
          closest = i;
          closestDist = dist;
        }
      }
      // Hysteresis prevents rapid string-card flicker near midpoints between adjacent strings.
      if (previousString !== null && previousString >= 0 && previousString < strings.length) {
        const prevDist = Math.abs(strings[previousString] - pitch.midi);
        string = closestDist + 0.35 < prevDist ? closest : previousString;
      } else {
        string = closest;
      }
    }
  }
  const detectedMidi = Math.round(pitch.midi);
  const midi = string !== null && strings ? strings[string] : detectedMidi;
  return { midi, detectedMidi, string, cents: (pitch.midi - midi) * 100 };
}

export function medianNumber(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}
