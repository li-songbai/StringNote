import type { LickBackingBar } from "./theory-licks";

export function createRhythmSection(audio: BaseAudioContext, bus: AudioNode) {
  let noise: AudioBuffer | undefined;

  function hit(at: number, length: number, peak: number, hz: number, kind: "kick" | "snare" | "hat" | "bass" | "body") {
    const env = audio.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(peak, at + (kind === "bass" ? 0.009 : 0.002));
    if (kind === "bass") env.gain.exponentialRampToValueAtTime(peak * 0.48, at + length * 0.82);
    env.gain.exponentialRampToValueAtTime(0.0001, at + length);
    env.connect(bus);
    if (kind === "snare" || kind === "hat") {
      if (!noise) {
        noise = audio.createBuffer(1, Math.ceil(audio.sampleRate * 0.32), audio.sampleRate);
        const data = noise.getChannelData(0);
        let seed = 71;
        for (let i = 0; i < data.length; i++) {
          seed = Math.imul(seed, 1664525) + 1013904223 | 0;
          data[i] = seed / 2147483648;
        }
      }
      const source = audio.createBufferSource();
      source.buffer = noise;
      const filter = audio.createBiquadFilter();
      filter.type = kind === "hat" ? "highpass" : "bandpass";
      filter.frequency.value = hz;
      source.connect(filter).connect(env);
      source.start(at);
      source.stop(at + length);
    } else {
      const osc = audio.createOscillator();
      osc.type = kind === "bass" ? "triangle" : "sine";
      osc.frequency.setValueAtTime(kind === "kick" ? 145 : hz, at);
      if (kind === "kick") osc.frequency.exponentialRampToValueAtTime(hz, at + 0.065);
      osc.connect(env);
      osc.start(at);
      osc.stop(at + length);
    }
  }

  return (time: number, beat: number, index: number, bar: LickBackingBar) => {
    const { groove, rootMidi } = bar;
    const soft = groove === "pad";
    const funk = groove === "funk";
    const fusion = groove === "fusion";
    const swing = groove === "shuffle";
    const off = swing ? 2 / 3 : 0.5;
    const level = soft ? 0.72 : 1;
    const bass = (offset: number, semi: number, duration: number, gain: number) =>
      hit(time + beat * offset, beat * duration, gain, 440 * 2 ** ((rootMidi - 12 + semi - 69) / 12), "bass");
    const kick = (offset: number) => hit(time + beat * offset, 0.27, 0.59 * level, 49, "kick");
    if (index % 2 === 0) {
      kick(0);
      bass(0, index === 2 && !soft ? 7 : 0, soft ? 1.86 : funk ? 0.39 : 0.9, 0.32);
    } else {
      hit(time, 0.22, 0.42 * level, 2400, "snare");
      hit(time, 0.14, 0.23 * level, 185, "body");
      if (!soft && !funk) bass(0, swing && index === 1 ? 7 : 0, off * 0.82, 0.22);
    }
    if (!soft && (index === 1 || index === 3 || funk)) {
      if (index === 1 || (funk && index === 2)) kick(off);
      bass(off, index === 3 ? 7 : 12, (1 - off) * 0.84, 0.21);
    }
    if (fusion) {
      hit(time, 0.28, 0.118, 5500, "hat");
      if (index % 2) hit(time + beat * 0.75, 0.1, 0.085, 3100, "snare");
      return;
    }
    hit(time, 0.082, 0.116 * level, 7100, "hat");
    hit(time + beat * off, index === 3 ? 0.19 : 0.065, 0.082 * level, 7900, "hat");
    if (funk) hit(time + beat * 0.75, 0.045, 0.05, 7400, "hat");
  };
}
