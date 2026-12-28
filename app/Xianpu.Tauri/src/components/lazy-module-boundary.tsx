import {
  Component,
  createContext,
  lazy,
  Suspense,
  useContext,
  type ComponentProps,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from "react";
import { formatIpcErrorMessage } from "@/api/ipc-types";
import { retryDynamicImport } from "@/services/lazy-module";

interface LazyRetryScope {
  /** Stable per-boundary identity so sibling panels never share retry or failure state. */
  readonly id: object;
  /** Incremented only when this boundary manually retries after an error. */
  readonly retryNonce: number;
}

const DEFAULT_LAZY_SCOPE: LazyRetryScope = { id: {}, retryNonce: 0 };
const LazyRetryContext = createContext<LazyRetryScope>(DEFAULT_LAZY_SCOPE);

/**
 * Wraps a dynamic component loader with automatic transient retries AND
 * clean manual recovery when rendered inside `<LazyModuleBoundary>`.
 *
 * The `React.lazy` instance is cached per boundary scope OUTSIDE the rendering fiber
 * (`WeakMap<boundaryId, { retryNonce, Component }>`), so React 19 initial Suspense
 * unwinds never discard and recreate the lazy wrapper in an infinite loop, sibling
 * boundaries remain isolated, and unmounted boundaries are garbage-collected cleanly.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithRetry<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
  retries = 2,
): ComponentType<ComponentProps<T>> {
  const cacheByBoundary = new WeakMap<
    object,
    { retryNonce: number; Component: LazyExoticComponent<T> }
  >();

  function RetryableLazy(props: ComponentProps<T>) {
    const scope = useContext(LazyRetryContext);
    let entry = cacheByBoundary.get(scope.id);
    if (!entry || entry.retryNonce !== scope.retryNonce) {
      entry = {
        retryNonce: scope.retryNonce,
        Component: lazy(() => retryDynamicImport(loader, { retries })),
      };
      cacheByBoundary.set(scope.id, entry);
    }
    const LazyComponent = entry.Component;
    return <LazyComponent {...props} />;
  }
  return RetryableLazy;
}

interface LazyLoadingStateProps {
  label?: string;
  compact?: boolean;
  fullScreen?: boolean;
}

export function LazyLoadingState({
  label,
  compact = false,
  fullScreen = false,
}: LazyLoadingStateProps) {
  const layoutClass = fullScreen
    ? compact
      ? "flex h-screen w-screen items-center justify-center bg-card px-3 text-center text-xs text-muted-foreground"
      : "flex h-screen w-screen items-center justify-center bg-background px-6 text-center text-xs text-muted-foreground"
    : compact
      ? "flex items-center justify-center gap-2 px-3 py-3 text-xs text-muted-foreground"
      : "flex items-center justify-center gap-2 px-4 py-8 text-xs text-muted-foreground";

  return (
    <div
      className={layoutClass}
      role="progressbar"
      aria-busy="true"
      aria-label={label ? `正在加载${label}` : "正在加载功能模块"}
    >
      <span className="inline-flex items-center gap-2">
        <span
          aria-hidden="true"
          className="size-2 shrink-0 animate-pulse rounded-full bg-primary/70"
        />
        <span>{label ? `正在准备${label}…` : "正在加载…"}</span>
      </span>
    </div>
  );
}

interface LazyModuleBoundaryProps {
  label?: string;
  compact?: boolean;
  fallback?: ReactNode;
  children: ReactNode;
}

interface LazyModuleBoundaryState {
  error: unknown;
  retryNonce: number;
}

export class LazyModuleBoundary extends Component<LazyModuleBoundaryProps, LazyModuleBoundaryState> {
  state: LazyModuleBoundaryState = { error: null, retryNonce: 0 };
  private readonly boundaryId: object = {};
  private cachedScope: LazyRetryScope = { id: this.boundaryId, retryNonce: 0 };

  static getDerivedStateFromError(error: unknown): Partial<LazyModuleBoundaryState> {
    return { error };
  }

  private getScope(): LazyRetryScope {
    if (this.cachedScope.retryNonce !== this.state.retryNonce) {
      this.cachedScope = { id: this.boundaryId, retryNonce: this.state.retryNonce };
    }
    return this.cachedScope;
  }

  private handleRetry = () => {
    this.setState((prev) => ({ error: null, retryNonce: prev.retryNonce + 1 }));
  };

  render() {
    if (this.state.error) {
      const compact = Boolean(this.props.compact);
      const detail = formatIpcErrorMessage(this.state.error, "请稍后重试加载。");
      return (
        <div
          role="alert"
          className={
            compact
              ? "flex h-full min-h-[120px] flex-col items-center justify-center gap-2 bg-card p-3 text-center text-xs text-muted-foreground"
              : "flex min-h-[180px] flex-col items-center justify-center gap-2.5 p-6 text-center text-xs text-muted-foreground"
          }
        >
          <p className="m-0 font-semibold text-foreground">
            {this.props.label ? `「${this.props.label}」模块加载失败` : "功能模块加载失败"}
          </p>
          <p className="m-0 max-w-sm break-words text-[11.5px] leading-relaxed text-muted-foreground">
            {detail}
          </p>
          <button
            type="button"
            autoFocus
            onClick={this.handleRetry}
            className="cursor-pointer rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground shadow-2xs outline-none transition hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            重试加载
          </button>
        </div>
      );
    }

    const fallback =
      this.props.fallback !== undefined ? (
        this.props.fallback
      ) : (
        <LazyLoadingState label={this.props.label} compact={this.props.compact} />
      );

    return (
      <LazyRetryContext.Provider value={this.getScope()}>
        <Suspense fallback={fallback}>{this.props.children}</Suspense>
      </LazyRetryContext.Provider>
    );
  }
}
