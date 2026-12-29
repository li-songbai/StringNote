type LyricSlots = { position: number; x: number; width: number }[];
// Incremental layouts reuse immutable slot arrays. Vertical reflow does not
// affect their horizontal hit targets, but a column or paper width change does.
const projectedSlots = new WeakMap<LyricSlots, { x: number; width: number; slots: LyricSlots }>();

export function projectLyricSlots(source: LyricSlots, x: number, width: number) {
  const cached = projectedSlots.get(source);
  if (cached && cached.x === x && cached.width === width) return cached.slots;
  const slots = source.map(slot => ({
    ...slot, x: (slot.x + x) / width * 100, width: slot.width / width * 100,
  }));
  projectedSlots.set(source, { x, width, slots });
  return slots;
}
