import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";
import "./styles/score-paper.css";
import "./styles/practice-dock.css";
import "./styles/dialogs.css";
import "./platform/android-layout.css";

const isTrayMenu = new URLSearchParams(window.location.search).get("tray") === "1";

if (isTrayMenu) {
  const TrayMenu = lazy(() => import("./components/tray-menu").then((m) => ({ default: m.TrayMenu })));
  createRoot(document.getElementById("root")!).render(
    <Suspense fallback={null}><TrayMenu /></Suspense>,
  );
} else {
  const MainApp = lazy(async () => {
    const [{ App }, { PlatformProvider }] = await Promise.all([
      import("./app"),
      import("./platform"),
    ]);
    return {
      default: () => (
        <PlatformProvider>
          <App />
        </PlatformProvider>
      ),
    };
  });
  createRoot(document.getElementById("root")!).render(
    <Suspense fallback={null}><MainApp /></Suspense>,
  );
}
