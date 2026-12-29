// Native events may arrive between dispatching a probe and receiving an empty reply.
export function createExternalOpenProbe() {
  let requested = 1;
  let drained = 0;
  return {
    notify() { requested++; },
    get pending() { return drained !== requested; },
    async read<T>(query: () => Promise<T | null>) {
      const version = requested;
      const ticket = await query();
      if (ticket === null && version === requested) drained = version;
      return ticket;
    },
  };
}
