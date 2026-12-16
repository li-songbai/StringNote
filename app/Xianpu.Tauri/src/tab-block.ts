export function normalizeTabBlock(first: number, last: number, bars: number): [number, number] | undefined {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first === last) return;
  const start = Math.min(first, last);
  const end = Math.max(first, last);
  if (start < 0 || end >= bars || end - start >= 64) return;
  return [start, end];
}

/** An insertion can remap an untouched loop, but never silently split its phrase. */
export function remapTabLoopForInsertion(loop: [number, number], after: number, count: number): [number, number] | undefined {
  if (after < loop[0]) return [loop[0] + count, loop[1] + count];
  if (after >= loop[1]) return loop;
  return undefined;
}
