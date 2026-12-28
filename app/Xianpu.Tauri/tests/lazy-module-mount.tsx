import assert from "node:assert/strict";
import React from "react";
import { renderToReadableStream } from "react-dom/server";
import { LazyModuleBoundary, lazyWithRetry } from "../src/components/lazy-module-boundary";

async function renderStreamToString(element: React.ReactElement, timeoutMs = 1500): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("React Suspense stream timed out (infinite retry loop)")), timeoutMs);
  try {
    const stream = await renderToReadableStream(element, {
      signal: controller.signal,
      onError() {
        // Handled by caller assertions or AbortController timeout.
      },
    });
    await stream.allReady;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let html = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      html += decoder.decode(value, { stream: true });
    }
    html += decoder.decode();
    return html;
  } finally {
    clearTimeout(timer);
  }
}

async function testLazyWithRetryMountsWithoutSuspenseLoop() {
  // 0. Uncommitted fiber discard simulation (exact React 19 client Suspense retry bug!):
  //    Calling the wrapped component across two separate render passes (fresh fiber / discarded hooks)
  //    under the same LazyModuleBoundary MUST return the exact same React.lazy type identity,
  //    while a sibling boundary gets its own isolated instance and manual retry replaces ONLY
  //    the retried boundary's entry.
  {
    const Target = lazyWithRetry(async () => ({ default: () => <div /> }), 1);
    const boundaryA = new LazyModuleBoundary({ label: "面板A", fallback: null, children: null });
    const boundaryB = new LazyModuleBoundary({ label: "面板B", fallback: null, children: null });

    const captureLazyType = async (boundary: LazyModuleBoundary) => {
      let capturedType: unknown = null;
      const scopeEl = boundary.render() as React.ReactElement<{ value: unknown }>;
      const Provider = scopeEl.type as React.Provider<unknown>;
      const Probe = () => {
        // Call Target inside a fresh component render with zero retained useMemo hooks.
        const child = (Target as (props: Record<string, never>) => React.ReactElement)({});
        capturedType = child.type;
        return <span>ok</span>;
      };
      await renderStreamToString(
        <Provider value={scopeEl.props.value}>
          <Probe />
        </Provider>,
      );
      return capturedType;
    };

    const typeAFirst = await captureLazyType(boundaryA);
    const typeASecond = await captureLazyType(boundaryA);
    const typeBFirst = await captureLazyType(boundaryB);

    assert.equal(
      typeAFirst,
      typeASecond,
      "uncommitted Suspense retry must reuse the exact same React.lazy instance (never recreate via useMemo)",
    );
    assert.notEqual(
      typeAFirst,
      typeBFirst,
      "sibling LazyModuleBoundary instances must never share the same cached lazy instance",
    );

    // Simulate manual retry ONLY on boundary A: A replaces its instance, B stays untouched!
    boundaryA.state = { error: null, retryNonce: 1 };
    const typeAAfterRetry = await captureLazyType(boundaryA);
    const typeBAfterARetry = await captureLazyType(boundaryB);

    assert.notEqual(
      typeAAfterRetry,
      typeAFirst,
      "manual retry on boundary A must replace the failed lazy instance",
    );
    assert.equal(
      typeBAfterARetry,
      typeBFirst,
      "manual retry on boundary A must NOT reset sibling boundary B",
    );
  }

  // 1. Delayed async dynamic import must invoke loader ONCE and mount cleanly (no infinite Suspense loop).
  let loaderCalls = 0;
  const DelayedPanel = lazyWithRetry(async () => {
    loaderCalls += 1;
    if (loaderCalls > 5) {
      throw new Error(`Infinite Suspense recreation loop detected: loader called ${loaderCalls} times`);
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
    return {
      default: ({ title }: { title: string }) => <section data-testid="panel">{title}</section>,
    };
  }, 1);

  const html = await renderStreamToString(
    <LazyModuleBoundary label="主工作区" fallback={<div role="status">加载中</div>}>
      <DelayedPanel title="弦笺已挂载" />
    </LazyModuleBoundary>,
  );
  assert.equal(loaderCalls, 1, `expected loader to be invoked exactly once, got ${loaderCalls}`);
  assert.ok(html.includes("弦笺已挂载"), `expected rendered panel content, got: ${html}`);

  // 2. Subsequent render inside a separate boundary instance invokes loader independently (no global shared state).
  const htmlSecond = await renderStreamToString(
    <LazyModuleBoundary label="次工作区" fallback={<div role="status">加载中</div>}>
      <DelayedPanel title="独立边界" />
    </LazyModuleBoundary>,
  );
  assert.equal(loaderCalls, 2, "separate LazyModuleBoundary must hold its own isolated cache slot");
  assert.ok(htmlSecond.includes("独立边界"));

  // 3. First attempt fails transiently, automatic retry succeeds and mounts without looping.
  let flakyCalls = 0;
  const FlakyPanel = lazyWithRetry(async () => {
    flakyCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (flakyCalls === 1) {
      throw new Error("模拟首次分包网络抖动");
    }
    return {
      default: () => <div data-testid="flaky-ok">恢复成功</div>,
    };
  }, 2);

  const flakyHtml = await renderStreamToString(
    <LazyModuleBoundary label="伴奏控制" fallback={<div>加载中</div>}>
      <FlakyPanel />
    </LazyModuleBoundary>,
  );
  assert.equal(flakyCalls, 2, "flaky loader should recover on first automatic retry");
  assert.ok(flakyHtml.includes("恢复成功"));

  // 4. Error boundary renders module label, readable error text (no [object Object]), and retry button.
  const boundary = new LazyModuleBoundary({
    label: "托盘菜单",
    compact: true,
    fallback: null,
    children: null,
  });
  boundary.state = {
    error: { code: "INTERNAL", message: "模块资源暂时不可用" },
    retryNonce: 0,
  };
  const errorTree = boundary.render() as React.ReactElement;
  const errorHtml = await renderStreamToString(errorTree);
  assert.ok(errorHtml.includes("托盘菜单"), "error UI must show module label");
  assert.ok(errorHtml.includes("模块资源暂时不可用"), "error UI must show readable error message");
  assert.equal(errorHtml.includes("[object Object]"), false, "error UI must never display [object Object]");
  assert.ok(errorHtml.includes("重试加载"), "error UI must include keyboard-accessible retry button");
  assert.ok(errorHtml.includes('role="alert"'), "error UI must announce via role=alert");
}

void testLazyWithRetryMountsWithoutSuspenseLoop()
  .then(() => {
    console.log("LAZY_MODULE_MOUNT_UI01_PASS");
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
