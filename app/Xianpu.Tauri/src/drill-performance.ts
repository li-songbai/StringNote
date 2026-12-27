import { playGuitarSample, type GuitarVoiceHandle } from "./guitar-sample-bank";
import { drillStepBeatBounds, isLickPreset, type DrillStep, type drillPresets, type LickBackingBar } from "./theory-drill";
import { createRhythmSection } from "./drill-rhythm";

type Preset = typeof drillPresets[number];

export function noteSeconds(sequence: DrillStep[], index: number, preset: Preset, tempo: number) {
  const last = Math.min(sequence.length - 1, index + (sequence[index].span ?? 1) - 1);
  const start = drillStepBeatBounds(index, preset.subdivision, preset.feel)[0];
  const end = drillStepBeatBounds(last, preset.subdivision, preset.feel)[1];
  return Math.max(0.03, (end - start) * 60 / tempo);
}

export function createDrillPerformance(
  audio: BaseAudioContext, channels: { demo: GainNode; backing: GainNode },
  sampleMap: Map<number, AudioBuffer>, backingSampleMap: Map<number, AudioBuffer>,
  activePreset: Preset, sequence: DrillStep[], first: number, demo: boolean, activeBackingBars: LickBackingBar[],
) {
  const perBar = activePreset.subdivision * 4;
  const lick = isLickPreset(activePreset);
  const rhythm = audio.createBiquadFilter();
  rhythm.type = "lowpass";
  rhythm.frequency.value = 1750;
  rhythm.Q.value = 0.7;
  rhythm.connect(channels.backing);
  const kit = createRhythmSection(audio, channels.backing);
  const activeStringVoices = new Map<number, GuitarVoiceHandle>();
  const activeBackingVoices: GuitarVoiceHandle[] = [];
  function playBackingChord(
    midis: readonly number[],
    startTime: number,
    lenSec: number,
    vol: number,
    staggerSec = 0.016,
    chokePrev = false,
  ) {
    if (chokePrev) {
      for (const voice of activeBackingVoices) voice.choke(startTime, 0.025);
      activeBackingVoices.length = 0;
    }
    const perNoteVol = vol / Math.max(1, Math.sqrt(midis.length));
    midis.forEach((midi, idx) => {
      const voice = playGuitarSample(
        audio,
        rhythm,
        backingSampleMap.get(midi),
        midi,
        startTime + idx * staggerSec,
        perNoteVol,
        lenSec,
        undefined,
        { tail: 0.04, expression: {}, fade: Math.min(0.08, lenSec * 0.25) },
      );
      if (voice) activeBackingVoices.push(voice);
    });
  }

  return (index: number, time: number, tempo: number) => {
    const step = sequence[index];
    const next = sequence[index + 1];
    if (activeBackingBars.length > 0 && step.beat) {
      const barIdx = Math.floor((first + index) / perBar) % activeBackingBars.length;
      const beatInBar = Math.floor((index % perBar) / activePreset.subdivision);
      const barChord = activeBackingBars[barIdx];
      const bSec = 60 / tempo;
      kit(time, bSec, beatInBar, barChord);
      const fullVoicing = [barChord.rootMidi, ...barChord.chordMidis];
      if (barChord.groove === "pad") {
        if (beatInBar === 0) playBackingChord(fullVoicing, time, bSec * 1.9, 0.44, 0.022, true);
        else if (beatInBar === 2) playBackingChord(barChord.chordMidis, time, bSec * 1.85, 0.30, 0.018, false);
      } else if (barChord.groove === "neoclassical") {
        if (beatInBar === 0) playBackingChord(fullVoicing, time, bSec * 3.8, 0.46, 0.02, true);
        else if (beatInBar === 2) playBackingChord([barChord.rootMidi], time, bSec * 1.8, 0.30, 0, false);
      } else if (barChord.groove === "power") {
        const power = [barChord.rootMidi, barChord.rootMidi + 7];
        if (beatInBar === 0) playBackingChord(fullVoicing, time, bSec * 0.72, 0.46, 0.008, true);
        else if (beatInBar === 2) playBackingChord(power, time, bSec * 0.65, 0.40, 0.008, true);
        else playBackingChord(power, time, bSec * 0.36, 0.28, 0.006, true);
      } else if (barChord.groove === "shuffle") {
        if (beatInBar === 0) playBackingChord(fullVoicing, time, bSec * 0.62, 0.44, 0.012, true);
        else if (beatInBar === 1) playBackingChord(barChord.chordMidis, time + bSec * (2 / 3), bSec * 0.28, 0.30, 0.008, false);
        else if (beatInBar === 2) playBackingChord(fullVoicing, time, bSec * 0.62, 0.38, 0.012, true);
        else if (beatInBar === 3) playBackingChord(barChord.chordMidis, time + bSec * (2 / 3), bSec * 0.28, 0.28, 0.008, false);
      } else if (barChord.groove === "fusion") {
        if (beatInBar === 0) playBackingChord(barChord.chordMidis, time, bSec * 1.25, 0.38, 0.01, true);
        if (beatInBar === 2) playBackingChord(barChord.chordMidis, time + bSec * 0.5, bSec * 0.55, 0.32, 0.006);
      } else if (barChord.groove === "funk") {
        if (beatInBar === 0) playBackingChord(fullVoicing, time, bSec * 0.38, 0.44, 0.01, true);
        else if (beatInBar === 1) playBackingChord(barChord.chordMidis, time + bSec * 0.5, bSec * 0.28, 0.34, 0.008, false);
        else if (beatInBar === 3) playBackingChord(barChord.chordMidis, time, bSec * 0.34, 0.36, 0.008, true);
      }
    }
    if (demo && !step.heldFrom) {
      const stepSec = noteSeconds(sequence, index, activePreset, tempo);
      if (!step.notes.length) {
        for (const voice of activeStringVoices.values()) voice.choke(time, 0.01);
        activeStringVoices.clear();
      } else {
        const previous = sequence[index - 1];
        const isLegato = step.pick === "hammer" || step.pick === "pull"
          || (lick && (previous?.link === "HammerOn" || previous?.link === "PullOff"));
        const noteLen = step.palmMute ? Math.max(0.035, stepSec * 0.44) : stepSec * (step.gate ?? (lick && step.link ? 1 : 0.96));
        const noteFade = step.palmMute ? Math.min(0.016, noteLen * 0.35) : Math.min(0.022, stepSec * 0.14);
        const baseVol = (step.velocity ?? 1) * (step.accent ? 0.88 : 0.66) * (isLegato ? 0.84 : 1) * (step.palmMute ? 0.86 : 1);
        const noteVol = baseVol / Math.max(1, Math.sqrt(step.notes.length));
        for (const note of step.notes) {
          // A double-stop hammer can leave the lower string ringing unchanged.
          if (lick && previous?.link && previous.notes.some(n => n.string === note.string && n.midi === note.midi)
            && (activeStringVoices.get(note.string)?.stopAt ?? 0) > time) continue;
          const tied = lick && step.link && next?.notes.some(n => n.string === note.string && n.midi === note.midi);
          const length = tied ? stepSec + noteSeconds(sequence, index + 1, activePreset, tempo) * 0.96 : noteLen;
          activeStringVoices.get(note.string)?.choke(time, isLegato ? 0.004 : 0.008);
          const target = step.slide ? next?.notes.find((item) => item.string === note.string)?.midi : undefined;
          const voice = playGuitarSample(
            audio,
            channels.demo,
            sampleMap.get(note.midi),
            note.midi,
            time,
            noteVol,
            length,
            target,
            { tail: step.palmMute ? 0.004 : target !== undefined ? 0.025 : 0.008, fade: step.span ? Math.min(0.12, stepSec * 0.16) : noteFade,
              expression: lick ? step : undefined, legato: lick && (isLegato || !!sequence[index - 1]?.slide) },
          );
          if (voice) activeStringVoices.set(note.string, voice);
        }
      }
    }
  };
}
