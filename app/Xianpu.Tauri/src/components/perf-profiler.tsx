import { useLayoutEffect, useRef, type ReactNode } from "react";
import { isPerfTracingEnabled, recordPerfCommit } from "@/perf";

/**
 * Production-safe React commit probe (ZERO overhead when perf tracing is OFF).
 *
 * Unlike `<React.Profiler>`, which React's production bundle strips into a no-op,
 * calling `usePerfCommit(id)` inside a component accurately records every real
 * render/commit in production builds when `globalThis.__XIANPU_PERF_ENABLED__ === true`.
 */
export function usePerfCommit(id: string): void {
  const mountedRef = useRef(false);
  const startMs = isPerfTracingEnabled() ? performance.now() : 0;
  useLayoutEffect(() => {
    if (!isPerfTracingEnabled()) return;
    const durationMs = Math.max(0, performance.now() - startMs);
    const phase = mountedRef.current ? "update" : "mount";
    mountedRef.current = true;
    recordPerfCommit(id, phase, durationMs);
  });
}

/** Compatibility wrapper for top-level slot boundaries. */
export function PerfProfiler({ id, children }: { id: string; children: ReactNode }) {
  usePerfCommit(id);
  return <>{children}</>;
}
