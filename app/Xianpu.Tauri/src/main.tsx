import { createRoot } from "react-dom/client";
import { LazyLoadingState, LazyModuleBoundary, lazyWithRetry } from "./components/lazy-module-boundary";
import { PerfProfiler } from "./components/perf-profiler";
import { markPerfStartup } from "./perf";
import "./style.css";
import "./styles/score-paper.css";
import "./styles/practice-dock.css";
import "./styles/dialogs.css";
import "./platform/android-layout.css";

markPerfStartup("entry");
const isTrayMenu = new URLSearchParams(window.location.search).get("tray") === "1";

if (isTrayMenu) {
  const TrayMenu = lazyWithRetry(() => import("./components/tray-menu").then((m) => {
    markPerfStartup("tray-chunk-loaded");
    return { default: m.TrayMenu };
  }));
  createRoot(document.getElementById("root")!).render(
    <LazyModuleBoundary
      label="托盘菜单"
      compact
      fallback={<LazyLoadingState label="托盘菜单" compact fullScreen />}
    >
      <PerfProfiler id="TrayMenu">
        <TrayMenu />
      </PerfProfiler>
    </LazyModuleBoundary>,
  );
} else {
  const MainApp = lazyWithRetry(async () => {
    const [{ App }, { PlatformProvider }] = await Promise.all([
      import("./app"),
      import("./platform"),
    ]);
    markPerfStartup("app-chunk-loaded");
    return {
      default: () => (
        <PlatformProvider>
          <App />
        </PlatformProvider>
      ),
    };
  });
  createRoot(document.getElementById("root")!).render(
    <LazyModuleBoundary
      label="弦笺主界面"
      fallback={<LazyLoadingState label="弦笺主界面" fullScreen />}
    >
      <MainApp />
    </LazyModuleBoundary>,
  );
}
