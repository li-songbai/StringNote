// One owner key is shared by successive drill players. Queue its release before
// closing Web Audio, not when that asynchronous operation eventually settles.
// A player closed during audio.resume() must never acquire shared focus later.
export type DrillAudioLease = { acquire(): Promise<boolean>; release(): void };

export function createDrillAudioLease(isCurrent: () => boolean, acquire: () => Promise<void>, release: () => void): DrillAudioLease {
  let requested = false;
  return {
    async acquire() {
      if (!isCurrent()) return false;
      requested = true;
      await acquire();
      return isCurrent();
    },
    release() {
      if (!requested) return;
      requested = false;
      release();
    },
  };
}
