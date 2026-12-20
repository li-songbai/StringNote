import assert from "node:assert/strict";
import { detectPitch, medianNumber, recentSignalRms, signalLevel, targetPitch } from "../src/pitch";
import { guitarTunings, midiFrequency } from "../src/tunings";

function synthesizePluck(
  hz: number,
  sampleRate: number,
  length: number,
  harmonics: readonly number[],
  amplitude = 0.25,
  noise = 0,
): Float32Array {
  const out = new Float32Array(length);
  let seed = Math.round(hz * 9973) >>> 0;
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    let sum = 0;
    for (let h = 0; h < harmonics.length; h++) {
      sum += harmonics[h] * Math.sin(2 * Math.PI * hz * (h + 1) * t + h * 0.4);
    }
    let n = 0;
    if (noise > 0) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      n = ((seed / 0xffffffff) * 2 - 1) * noise;
    }
    out[i] = sum * amplitude + n;
  }
  return out;
}

// 1. All 6 standard strings at both 48 kHz and 44.1 kHz
for (const rate of [48_000, 44_100]) {
  for (const midi of guitarTunings.standard.midi) {
    const hz = midiFrequency(midi, 440);
    const pcm = synthesizePluck(hz, rate, 8192, [1.0, 0.7, 0.45, 0.25], 0.12);
    const pitch = detectPitch(pcm, rate, 440);
    assert.ok(pitch, `expected pitch for MIDI ${midi} at ${rate} Hz`);
    const centsErr = Math.abs((pitch.midi - midi) * 100);
    assert.ok(centsErr <= 1.5, `MIDI ${midi} @ ${rate}Hz error ${centsErr.toFixed(2)} cents`);
  }
}

// 2. Low alternate tunings: Drop C (C2 = 65.41 Hz) and Drop D (D2 = 73.42 Hz)
for (const midi of [36, 38]) {
  const hz = midiFrequency(midi, 440);
  const pcm = synthesizePluck(hz, 48_000, 8192, [0.45, 1.0, 0.75, 0.4], 0.12);
  const pitch = detectPitch(pcm, 48_000, 440);
  assert.ok(pitch, `expected low-string pitch for MIDI ${midi}`);
  assert.ok(Math.abs((pitch.midi - midi) * 100) <= 2.0, `low string MIDI ${midi} drifted: ${pitch.midi}`);
}

// 3. Acoustic / phone-mic weak fundamental on 6th string E2 (2nd & 3rd harmonics dominate)
{
  const e2 = midiFrequency(40, 440);
  const pcm = synthesizePluck(e2, 48_000, 8192, [0.15, 1.0, 0.65, 0.35], 0.1);
  const pitch = detectPitch(pcm, 48_000, 440);
  assert.ok(pitch, "weak-fundamental E2 should still detect");
  assert.ok(Math.abs(pitch.midi - 40) < 0.05, `weak-fundamental E2 must not octave-jump (got MIDI ${pitch.midi.toFixed(2)})`);
}

// 4. Higher strings (E3, B3, E4) must not falsely drop down an octave — including B3 with
// realistic ~110 Hz guitar body Helmholtz / sympathetic 5th-string resonance
for (const midi of [52, 59, 64]) {
  const hz = midiFrequency(midi, 440);
  const pcm = synthesizePluck(hz, 48_000, 8192, [1.0, 0.55, 0.25], 0.12, 0.002);
  const pitch = detectPitch(pcm, 48_000, 440);
  assert.ok(pitch, `expected pitch for MIDI ${midi}`);
  assert.ok(Math.abs(pitch.midi - midi) < 0.05, `MIDI ${midi} must not drop an octave (got ${pitch.midi.toFixed(2)})`);
}
{
  // Stress test: 2nd string B3 (246.94 Hz) with EQUAL-AMPLITUDE (0 dB!) 110 Hz body/5th-string
  // resonance AND 50/100 Hz AC mains hum must still lock onto 2nd string B3 within < 1.5 cents!
  const b3 = midiFrequency(59, 440);
  const a2 = midiFrequency(45, 440);
  const pcm = synthesizePluck(b3, 48_000, 8192, [1.0, 0.55, 0.28, 0.14], 0.12);
  for (let i = 0; i < pcm.length; i++) {
    const t = i / 48_000;
    pcm[i] += 0.12 * Math.sin(2 * Math.PI * a2 * t)
      + 0.03 * Math.sin(2 * Math.PI * 50 * t)
      + 0.03 * Math.sin(2 * Math.PI * 100 * t);
  }
  const pitch = detectPitch(pcm, 48_000, 440);
  assert.ok(pitch, "B3 with heavy 110 Hz body/5th-string resonance and mains hum should detect");
  const target = targetPitch(pitch, guitarTunings.standard.midi, null);
  assert.equal(target.string, 4, `2nd string B3 must map to 2nd string (index 4), not 5th string (got index ${target.string}, midi ${pitch.midi.toFixed(2)})`);
  assert.ok(Math.abs((pitch.midi - 59) * 100) <= 1.5, `B3 cents error too large: ${((pitch.midi - 59) * 100).toFixed(2)}`);
}

// 5. Quiet sustain tail (~ -47 dBFS) still tracks cleanly, while pure white noise is rejected
{
  const d3 = midiFrequency(50, 440);
  const quiet = synthesizePluck(d3, 48_000, 8192, [1.0, 0.6, 0.3], 0.005);
  const pitch = detectPitch(quiet, 48_000, 440);
  assert.ok(pitch, "quiet sustain tail at -47 dBFS should stay locked");
  assert.ok(Math.abs((pitch.midi - 50) * 100) <= 2.0);

  const whiteNoise = synthesizePluck(100, 48_000, 8192, [0], 0, 0.03);
  assert.equal(detectPitch(whiteNoise, 48_000, 440), null, "white noise must be rejected");
}

// 6. Accurate cents reading on detuned strings and custom A4 calibration (432 Hz)
{
  const detunedHz = midiFrequency(45 - 0.12, 440); // A2 - 12 cents
  const pitch = detectPitch(synthesizePluck(detunedHz, 48_000, 8192, [1.0, 0.5, 0.2], 0.1), 48_000, 440);
  assert.ok(pitch);
  const target = targetPitch(pitch, guitarTunings.standard.midi, null);
  assert.equal(target.string, 1);
  assert.equal(target.midi, 45);
  assert.ok(Math.abs(target.cents - (-12)) <= 1.5, `expected -12 cents, got ${target.cents.toFixed(2)}`);

  const a432 = midiFrequency(55, 432);
  const pitch432 = detectPitch(synthesizePluck(a432, 48_000, 8192, [1.0, 0.4], 0.1), 48_000, 432);
  assert.ok(pitch432 && Math.abs((pitch432.midi - 55) * 100) <= 1.5);
}

// 7. Auto-string hysteresis and detectedMidi reporting when far out of tune
{
  const strings = guitarTunings.standard.midi; // [40, 45, 50, 55, 59, 64]
  const nearMid = { frequency: 95, confidence: 0.95, midi: 42.6, rms: 0.1 }; // 0.1 semitone past E2/A2 midpoint
  assert.equal(targetPitch(nearMid, strings, null, 0).string, 0, "hysteresis keeps previous string near midpoint");
  assert.equal(targetPitch(nearMid, strings, null, 1).string, 1, "hysteresis keeps upper string near midpoint");

  const clearlyUpper = { frequency: 100, confidence: 0.95, midi: 43.0, rms: 0.1 };
  assert.equal(targetPitch(clearlyUpper, strings, null, 0).string, 1, "switches once clearly past midpoint");

  const farFlatA = { frequency: 98, confidence: 0.95, midi: 43.0, rms: 0.1 }; // G2 while locked on 5th string A2
  const lockedTarget = targetPitch(farFlatA, strings, 1);
  assert.equal(lockedTarget.midi, 45);
  assert.equal(lockedTarget.detectedMidi, 43);
  assert.ok(Math.abs(lockedTarget.cents - (-200)) < 0.01);
}

// 8. Left-hand muted 1st string (fundamental E4 killed, leaving only 2nd/3rd harmonics 659/988 Hz)
// must be rejected in 6-string tuning mode rather than triggering a sharp/phantom note
{
  const e4 = midiFrequency(64, 440);
  const mutedOvertones = synthesizePluck(e4, 48_000, 8192, [0.0, 1.0, 0.55, 0.25], 0.04);
  const stdBounds = { minMidi: 36, maxMidi: 68 };
  assert.equal(
    detectPitch(mutedOvertones, 48_000, 440, undefined, stdBounds),
    null,
    "muted 1st-string residual overtones (659/988 Hz without E4 fundamental) must be ignored",
  );
}

// 9. 5th string A2 (110 Hz) with acoustic body A0 cavity-coupling amplitude beating stays accurate
{
  const a2 = midiFrequency(45, 440);
  const pcm = synthesizePluck(a2, 48_000, 8192, [1.0, 0.8, 0.5, 0.3], 0.12);
  for (let i = 0; i < pcm.length; i++) {
    const t = i / 48_000;
    pcm[i] *= 0.72 + 0.28 * Math.sin(2 * Math.PI * 3.8 * t);
  }
  const pitch = detectPitch(pcm, 48_000, 440, undefined, { minMidi: 36, maxMidi: 68 });
  assert.ok(pitch, "A2 with A0 cavity beating should detect");
  assert.ok(Math.abs((pitch.midi - 45) * 100) <= 1.5, `A2 beating cents drift: ${((pitch.midi - 45) * 100).toFixed(2)}`);
}

// 10. Fast recentSignalRms detects a mute in the newest 35ms even while older 135ms in buffer is loud
{
  const buf = synthesizePluck(midiFrequency(64, 440), 48_000, 8192, [1.0, 0.5], 0.15);
  const muteStart = buf.length - Math.round(48_000 * 0.036);
  for (let i = muteStart; i < buf.length; i++) buf[i] *= 0.08;
  assert.ok(recentSignalRms(buf, 48_000, 0.035) < 0.02, "recentSignalRms must immediately reflect muted tail");
}

// 11. Signal level meter and median outlier filter
{
  assert.equal(signalLevel(new Float32Array(1024)), 0);
  const mid = signalLevel(synthesizePluck(110, 48_000, 1024, [1], 0.05));
  assert.ok(mid > 0.4 && mid < 0.95, `expected mid level in (0.4, 0.95), got ${mid}`);
  assert.equal(medianNumber([-10, -11, 45, -10.5, -9.8]), -10);
}

console.log("PITCH_TUNER_TESTS_PASS");
