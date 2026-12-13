// Backing/TAB use the native mixer; short browser synths share this output gate.
let muted = false;
const taps = new WeakMap<AudioContext, GainNode>();
const active = new Set<WeakRef<GainNode>>();

export function webAudioOutput(context: AudioContext): GainNode {
  const prior = taps.get(context);
  if (prior) return prior;
  const gain = context.createGain();
  gain.gain.value = muted ? 0 : 1;
  gain.connect(context.destination);
  taps.set(context, gain);
  for (const reference of active) {
    const node = reference.deref();
    if (!node || node.context.state === "closed") active.delete(reference);
  }
  active.add(new WeakRef(gain));
  return gain;
}

export function setWebAudioMuted(next: boolean): void {
  muted = next;
  for (const reference of active) {
    const gain = reference.deref();
    if (!gain || gain.context.state === "closed") active.delete(reference);
    else gain.gain.value = next ? 0 : 1;
  }
}
