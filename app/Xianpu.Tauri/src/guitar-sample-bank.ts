import { invoke } from "@tauri-apps/api/core";
import { toneCategoryForKey, type GuitarTone } from "@/session";
import { midiFrequency } from "@/tunings";

type CachedRawSample = {
  sampleRate: number;
  pcm: Float32Array;
};

const rawSampleCache = new Map<string, CachedRawSample>();
const fallbackSampleCache = new Map<string, CachedRawSample>();
const pendingSamples = new Map<string, Promise<void>>();
const sustainLoopCache = new WeakMap<AudioBuffer, Map<number, readonly [number, number]>>();
let cacheGeneration = 0;
const sampleKey = (tone: GuitarTone, midi: number) => `${tone}:${midi}`;
const uniqueMidis = (midis: readonly number[]) =>
  [...new Set(midis.map((midi) => Math.max(24, Math.min(108, Math.round(midi)))))];

/** Clear cached SoundFont samples (e.g. if the user replaces a custom .sf2 slot). */
export function clearGuitarSampleCache() {
  cacheGeneration++;
  rawSampleCache.clear();
  fallbackSampleCache.clear();
  pendingSamples.clear();
}

function synthesizeKarplusStrong(sampleRate: number, midi: number, tone: GuitarTone): Float32Array {
  const category = toneCategoryForKey(tone);
  const duration = 1.15;
  const total = Math.floor(sampleRate * duration);
  const out = new Float32Array(total);
  const freq = midiFrequency(midi, 440);
  const period = Math.max(2, Math.round(sampleRate / freq));
  const ring = new Float32Array(period);
  // Bright noise burst + subtle fundamental pluck excitation
  let seed = (midi * 2654435761) >>> 0;
  for (let i = 0; i < period; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = (seed / 0xffffffff) * 2 - 1;
    const fund = Math.sin((2 * Math.PI * i) / period);
    ring[i] = category === "nylon" ? 0.55 * noise + 0.45 * fund : 0.78 * noise + 0.22 * fund;
  }
  const damp = category === "nylon" ? 0.992 : category === "overdrive" ? 0.997 : 0.995;
  let idx = 0;
  for (let n = 0; n < total; n++) {
    const cur = ring[idx];
    const next = ring[(idx + 1) % period];
    const filtered = (cur + next) * 0.5 * damp;
    ring[idx] = filtered;
    idx = (idx + 1) % period;
    const sample = category === "overdrive" ? Math.tanh(cur * 2.8) * 0.72 : cur;
    out[n] = sample;
  }
  // Normalize & apply clean tail fade
  let peak = 0.001;
  for (let i = 0; i < total; i++) peak = Math.max(peak, Math.abs(out[i]));
  const scale = 0.85 / peak;
  const fade = Math.min(Math.floor(sampleRate * 0.03), total);
  for (let i = 0; i < total; i++) {
    const env = i >= total - fade ? (total - i) / fade : 1;
    out[i] *= scale * env;
  }
  return out;
}

function decodeBinaryBank(buffer: ArrayBuffer, tone: GuitarTone) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 8) return;
  const sampleRate = view.getUint32(0, true);
  const count = view.getUint32(4, true);
  let offset = 8;
  for (let i = 0; i < count && offset + 5 <= buffer.byteLength; i++) {
    const midi = view.getUint8(offset);
    const len = view.getUint32(offset + 1, true);
    offset += 5;
    if (offset + len * 2 > buffer.byteLength) break;
    const pcm = new Float32Array(len);
    for (let s = 0; s < len; s++) {
      pcm[s] = view.getInt16(offset + s * 2, true) / 32768;
    }
    offset += len * 2;
    rawSampleCache.set(`${tone}:${midi}`, { sampleRate, pcm });
  }
}

/** Pre-render native samples without opening or playing an AudioContext. */
export async function warmGuitarSamples(midis: readonly number[], tone: GuitarTone = "steel"): Promise<void> {
  const generation = cacheGeneration;
  const keys = uniqueMidis(midis);
  const missing = keys.filter((midi) => {
    const key = sampleKey(tone, midi);
    return !rawSampleCache.has(key) && !pendingSamples.has(key);
  });
  for (let start = 0; start < missing.length; start += 64) {
    const chunk = missing.slice(start, start + 64);
    const job = (async () => {
      try {
        const bytes = await invoke<ArrayBuffer>("render_soundfont_notes", { midis: chunk, tone });
        if (generation === cacheGeneration && bytes instanceof ArrayBuffer) decodeBinaryBank(bytes, tone);
      } catch {
        // Browser preview or a transient native failure: leave the key retryable.
      }
    })().finally(() => {
      for (const midi of chunk) {
        const key = sampleKey(tone, midi);
        if (pendingSamples.get(key) === job) pendingSamples.delete(key);
      }
    });
    for (const midi of chunk) pendingSamples.set(sampleKey(tone, midi), job);
  }
  await Promise.all(new Set(keys.map((midi) => pendingSamples.get(sampleKey(tone, midi)))));
}

export async function loadGuitarSamples(
  audio: AudioContext,
  midis: readonly number[],
  tone: GuitarTone = "steel",
): Promise<Map<number, AudioBuffer>> {
  const unique = uniqueMidis(midis);
  // Only a real consumer needs to retry after an invalidation. Superseded
  // background work must not render the old selection again.
  let generation: number;
  do {
    generation = cacheGeneration;
    await warmGuitarSamples(unique, tone);
  } while (generation !== cacheGeneration);
  const buffers = new Map<number, AudioBuffer>();
  for (const midi of unique) {
    let raw = rawSampleCache.get(sampleKey(tone, midi));
    if (!raw) {
      const fbKey = `${audio.sampleRate}:${tone}:${midi}`;
      raw = fallbackSampleCache.get(fbKey);
      if (!raw) {
        raw = { sampleRate: audio.sampleRate, pcm: synthesizeKarplusStrong(audio.sampleRate, midi, tone) };
        fallbackSampleCache.set(fbKey, raw);
      }
    }
    const buf = audio.createBuffer(1, raw.pcm.length, raw.sampleRate);
    buf.copyToChannel(raw.pcm as Float32Array<ArrayBuffer>, 0);
    buffers.set(midi, buf);
  }
  return buffers;
}

export type GuitarVoiceHandle = {
  stopAt: number;
  choke: (atTime: number, fadeSec?: number) => void;
};

export type GuitarSampleOptions = {
  /** Extra sustain tail added beyond `length` (default 0.08s for ringing chords; set small for tight drills). */
  tail?: number;
  /** Release fade-out duration at the end of the note (default 0.035s). */
  fade?: number;
  expression?: import("./theory-licks").LickExpression;
  legato?: boolean;
};

export function playGuitarSample(
  audio: BaseAudioContext,
  output: AudioNode,
  buffer: AudioBuffer | undefined,
  midi: number,
  time: number,
  volume: number,
  length: number,
  slideTo?: number,
  options?: GuitarSampleOptions,
): GuitarVoiceHandle | null {
  if (volume <= 0 || !buffer) return null;
  const source = audio.createBufferSource();
  const gain = audio.createGain();
  source.buffer = buffer;
  if (slideTo !== undefined && slideTo !== midi) {
    const ratio = Math.pow(2, (slideTo - midi) / 12);
    source.playbackRate.setValueAtTime(1, time + length * 0.45);
    source.playbackRate.exponentialRampToValueAtTime(ratio, time + length * 0.92);
  }
  const expr = options?.expression;
  if (expr?.bend || expr?.vibrato) {
    const points = new Float32Array(Math.ceil(length * 100) + 2);
    const smooth = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, x)));
    for (let i = 0; i < points.length; i++) {
      const phase = i / (points.length - 1);
      const seconds = phase * length;
      const rise = smooth((seconds - 0.024) / Math.min(0.23, length * 0.37));
      const fall = expr.release ? smooth((phase - 0.61) / 0.32) : 0;
      const late = seconds - Math.min(0.34, length * 0.47);
      points[i] = 100 * (expr.bend ?? 0) * rise * (1 - fall)
        + (expr.vibrato ?? 0) * smooth(late / 0.16) * Math.sin(2 * Math.PI * 5.35 * late);
    }
    source.detune.setValueCurveAtTime(points, time, length);
  }
  const tail = Math.max(0, options?.tail ?? 0.08);
  const fade = Math.max(0.008, options?.fade ?? 0.035);
  // Sustain beyond the SoundFont note-off using a cached phase-matched loop in the stable body.
  const sustain = expr && length * 1.14 > buffer.duration * 0.74 && buffer.duration > 0.4;
  if (sustain) {
    let byMidi = sustainLoopCache.get(buffer);
    if (!byMidi) {
      byMidi = new Map();
      sustainLoopCache.set(buffer, byMidi);
    }
    let bounds = byMidi.get(midi);
    if (!bounds) {
      const data = buffer.getChannelData(0);
      const start = Math.floor(data.length * 0.25);
      const period = buffer.sampleRate / midiFrequency(midi, 440);
      const center = start + Math.round(data.length * 0.32 / period) * period;
      let best = Infinity;
      let bestEnd = Math.round(center);
      const minEnd = Math.max(start + 48, Math.round(center - period / 2));
      const maxEnd = Math.min(data.length - 49, Math.round(center + period / 2));
      for (let end = minEnd; end <= maxEnd; end++) {
        let error = 0;
        for (let j = -48; j < 48; j++) error += (data[start + j] - data[end + j]) ** 2;
        if (error < best) {
          best = error;
          bestEnd = end;
        }
      }
      bounds = [start / buffer.sampleRate, bestEnd / buffer.sampleRate];
      byMidi.set(midi, bounds);
    }
    source.loop = true;
    source.loopStart = bounds[0];
    source.loopEnd = bounds[1];
  }
  const stopAt = time + Math.max(0.04, sustain ? length + tail : Math.min(length + tail, buffer.duration));
  const releaseStart = Math.max(time + 0.015, stopAt - fade);
  gain.gain.setValueAtTime(options?.legato ? 0 : volume, time);
  if (options?.legato) gain.gain.linearRampToValueAtTime(volume, time + 0.012);
  gain.gain.linearRampToValueAtTime(sustain ? volume * 0.72 : volume, releaseStart);
  gain.gain.linearRampToValueAtTime(0.0005, stopAt);
  source.connect(gain).connect(output);
  source.start(time);
  source.stop(stopAt + 0.01);
  let choked = false;
  return {
    stopAt,
    choke(atTime: number, fadeSec = 0.008) {
      if (choked || atTime >= stopAt) return;
      choked = true;
      const start = Math.max(time, atTime);
      const end = Math.min(stopAt, start + Math.max(0.004, fadeSec));
      const levelAtStart = start <= releaseStart
        ? volume
        : volume * Math.max(0.0005, (stopAt - start) / Math.max(0.001, stopAt - releaseStart));
      gain.gain.cancelScheduledValues(start);
      gain.gain.setValueAtTime(levelAtStart, start);
      gain.gain.linearRampToValueAtTime(0, end);
    },
  };
}

// Match the native practice_mix woodblock amplitudes so metronome loudness aligns
// across daily drill (Web Audio), standalone metronome, and backing click (Rust).
export function woodblockSamples(rate: number, accent: boolean): Float32Array {
  const pcm = new Float32Array(Math.floor(rate * 0.048));
  const frequency = accent ? 1320 : 920;
  const amplitude = accent ? 0.48 : 0.37;
  for (let frame = 0; frame < pcm.length; frame++) {
    const t = frame / rate;
    const phase = 2 * Math.PI * frequency * t;
    const body = 0.72 * Math.sin(phase) + 0.28 * Math.sin(phase * 2.38);
    const mallet = 0.35 * Math.sin(phase * 3.85) * Math.exp(-420 * t);
    const envelope = Math.min(1, t / 0.0005, (pcm.length - 1 - frame) / (rate * 0.003));
    pcm[frame] = amplitude * envelope * (body * Math.exp(-92 * t) + mallet);
  }
  return pcm;
}

const clicks = new WeakMap<AudioContext, Map<boolean, AudioBuffer>>();

export function playWoodblockClick(
  audio: AudioContext,
  output: AudioNode,
  time: number,
  accent: boolean,
  volume: number,
) {
  if (volume <= 0) return;
  let bank = clicks.get(audio);
  if (!bank) {
    bank = new Map();
    clicks.set(audio, bank);
  }
  let buffer = bank.get(accent);
  if (!buffer) {
    const samples = woodblockSamples(audio.sampleRate, accent);
    buffer = audio.createBuffer(1, samples.length, audio.sampleRate);
    buffer.getChannelData(0).set(samples);
    bank.set(accent, buffer);
  }
  const source = audio.createBufferSource();
  const gain = audio.createGain();
  source.buffer = buffer;
  gain.gain.value = volume;
  source.connect(gain).connect(output);
  source.start(time);
}
