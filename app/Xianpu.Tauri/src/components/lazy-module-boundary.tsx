import {
  Component,
  createContext,
  lazy,
  Suspense,
  useContext,
  useMemo,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import { retryDynamicImport } from "@/services/lazy-module";

const LazyRetryContext = createContext(0);

/**
 * Wraps a dynamic component loader with automatic transient retries AND
 * clean manual recovery when rendered inside `<LazyModuleBoundary>`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithRetry<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
  retries = 2,
): ComponentType<ComponentProps<T>> {
  function RetryableLazy(props: ComponentProps<T>) {
    const retryNonce = useContext(LazyRetryContext);
    const LazyComponent = useMemo(
      () => lazy(() => retryDynamicImport(loader, { retries })),
      // Re-instantiate React.lazy when the boundary increments retryNonce so a
      // previously rejected chunk promise never stays permanently stuck.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [retryNonce],
    );
    return <LazyComponent {...props} />;
  }
  return RetryableLazy;
}

interface LazyModuleBoundaryProps {
  label?: string;
  fallback: ReactNode;
  children: ReactNode;
}

interface LazyModuleBoundaryState {
  error: unknown;
  retryNonce: number;
}

export class LazyModuleBoundary extends Component<LazyModuleBoundaryProps, LazyModuleBoundaryState> {
  state: LazyModuleBoundaryState = { error: null, retryNonce: 0 };

  static getDerivedStateFromError(error: unknown): Partial<LazyModuleBoundaryState> {
    return { error };
  }

  private handleRetry = () => {
    this.setState((prev) => ({ error: null, retryNonce: prev.retryNonce + 1 }));
  };

  render() {
    if (this.state.error) {
      return (
        <div role="alert" className="flex flex-col items-center justify-center gap-2.5 p-6 text-center text-xs text-muted-foreground">
          <p className="m-0 font-medium text-foreground">
            {this.props.label ? `「${this.props.label}」模块加载失败` : "功能模块加载失败"}
          </p>
          <p className="m-0 max-w-sm text-[11px] opacity-80">
            {this.state.error instanceof Error ? this.state.error.message : String(this.state.error)}
          </p>
          <button
            type="button"
            onClick={this.handleRetry}
            className="cursor-pointer rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground shadow-2xs transition hover:bg-accent"
          >
            重试加载
          </button>
        </div>
      );
    }

    return (
      <LazyRetryContext.Provider value={this.state.retryNonce}>
        <Suspense fallback={this.props.fallback}>{this.props.children}</Suspense>
      </LazyRetryContext.Provider>
    );
  }
}
