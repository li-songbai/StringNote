/**
 * Pure, React-free and WebView-free retry wrapper for dynamic `import()` calls.
 *
 * Ensures transient asset-loading hiccups recover automatically without getting
 * stuck on a cached rejected Promise, while preserving clear localized errors
 * when loading fails repeatedly.
 */

export interface RetryImportOptions {
  retries?: number;
  delayMs?: number;
  onRetry?: (attempt: number, error: unknown) => void;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => {
  setTimeout(resolve, ms);
});

export async function retryDynamicImport<T>(
  loader: () => Promise<T>,
  options: RetryImportOptions = {},
): Promise<T> {
  const retries = Math.max(0, Math.floor(options.retries ?? 2));
  const delayMs = Math.max(0, options.delayMs ?? 120);
  const sleep = options.sleep ?? defaultSleep;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await loader();
    } catch (error) {
      lastError = error;
      if (attempt >= retries) break;
      options.onRetry?.(attempt + 1, error);
      if (delayMs > 0) {
        await sleep(delayMs * (attempt + 1));
      }
    }
  }
  throw lastError;
}
