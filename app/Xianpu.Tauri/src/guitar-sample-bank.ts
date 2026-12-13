import { invoke } from "@tauri-apps/api/core";
import type { GuitarTone } from "@/session";
import { midiFrequency } from "@/tunings";

type CachedRawSample = {
  sampleRate: number;
  pcm: Float32Array;
};

const rawSampleCache = new Map<string, CachedRawSample>();

/** Clear cached SoundFont samples (e.g. if the user replaces a custom .sf2 slot). */
export function clearGuitarSampleCache() {
  rawSampleCache.clear();
}

function synthesizeKarplusStrong(sampleRate: number, midi: number, tone: GuitarTone): Float32Array {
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
    ring[i] = tone === "nylon" ? 0.55 * noise + 0.45 * fund : 0.78 * noise + 0.22 * fund;
  }
  const damp = tone === "nylon" ? 0.992 : tone === "overdrive" ? 0.997 : 0.995;
  let idx = 0;
  for (let n = 0; n < total; n++) {
    const cur = ring[idx];
    const next = ring[(idx + 1) % period];
    const filtered = (cur + next) * 0.5 * damp;
    ring[idx] = filtered;
    idx = (idx + 1) % period;
    const sample = tone === "overdrive" ? Math.tanh(cur * 2.8) * 0.72 : cur;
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

export async function loadGuitarSamples(
  audio: AudioContext,
  midis: number[],
  tone: GuitarTone = "steel",
): Promise<Map<number, AudioBuffer>> {
  const unique = [...new Set(midis.map((m) => Math.max(24, Math.min(108, Math.round(m)))))];
  const missing = unique.filter((midi) => !rawSampleCache.has(`${tone}:${midi}`));

  if (missing.length > 0) {
    try {
      for (let i = 0; i < missing.length; i += 64) {
        const chunk = missing.slice(i, i + 64);
        const bytes = await invoke<ArrayBuffer>("render_soundfont_notes", { midis: chunk, tone });
        if (bytes instanceof ArrayBuffer && bytes.byteLength >= 8) {
          decodeBinaryBank(bytes, tone);
        }
      }
    } catch {
      // Fallback to Karplus-Strong synthesis below when outside Tauri.
    }
    for (const midi of missing) {
      const key = `${tone}:${midi}`;
      if (!rawSampleCache.has(key)) {
        rawSampleCache.set(key, {
          sampleRate: audio.sampleRate,
          pcm: synthesizeKarplusStrong(audio.sampleRate, midi, tone),
        });
      }
    }
  }

  const buffers = new Map<number, AudioBuffer>();
  for (const midi of unique) {
    const raw = rawSampleCache.get(`${tone}:${midi}`);
    if (!raw) continue;
    const buf = audio.createBuffer(1, raw.pcm.length, raw.sampleRate);
    buf.copyToChannel(new Float32Array(raw.pcm), 0);
    buffers.set(midi, buf);
  }
  return buffers;
}

export function playGuitarSample(
  audio: AudioContext,
  output: AudioNode,
  buffer: AudioBuffer | undefined,
  midi: number,
  time: number,
  volume: number,
  length: number,
  slideTo?: number,
) {
  if (volume <= 0 || !buffer) return;
  const source = audio.createBufferSource();
  const gain = audio.createGain();
  source.buffer = buffer;
  if (slideTo !== undefined && slideTo !== midi) {
    const ratio = Math.pow(2, (slideTo - midi) / 12);
    source.playbackRate.setValueAtTime(1, time + length * 0.45);
    source.playbackRate.exponentialRampToValueAtTime(ratio, time + length * 0.92);
  }
  const stopAt = time + Math.max(0.08, Math.min(length + 0.08, buffer.duration));
  const releaseStart = Math.max(time + 0.02, stopAt - 0.035);
  gain.gain.setValueAtTime(volume, time);
  gain.gain.setValueAtTime(volume, releaseStart);
  gain.gain.linearRampToValueAtTime(0.0005, stopAt);
  source.connect(gain).connect(output);
  source.start(time);
  source.stop(stopAt + 0.01);
}

export function playWoodblockClick(
  audio: AudioContext,
  output: AudioNode,
  time: number,
  accent: boolean,
  volume: number,
) {
  if (volume <= 0) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = "triangle";
  const freq = accent ? 1120 : 820;
  osc.frequency.setValueAtTime(freq, time);
  osc.frequency.exponentialRampToValueAtTime(freq * 0.72, time + 0.032);
  gain.gain.setValueAtTime(0.001, time);
  gain.gain.exponentialRampToValueAtTime(volume, time + 0.003);
  gain.gain.exponentialRampToValueAtTime(0.0005, time + 0.038);
  osc.connect(gain).connect(output);
  osc.start(time);
  osc.stop(time + 0.042);
}
