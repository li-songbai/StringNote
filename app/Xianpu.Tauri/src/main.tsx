import { createRoot } from "react-dom/client";
import { App } from "./app";
import { PlatformProvider } from "./platform";
import "./style.css";
import "./platform/android-layout.css";

createRoot(document.getElementById("root")!).render(<PlatformProvider><App /></PlatformProvider>);
