import { invoke } from "@tauri-apps/api/core";
import { createContext, useContext, useEffect, useState, type PropsWithChildren } from "react";
import { installAndroidLifecycle } from "./platform/android";
import { installAndroidOverlayViewport } from "./platform/android-overlay";

export type PlatformCapabilities = {
  windowsShell: boolean;
  macosShell: boolean;
  macosUpdateArch: "arm64" | "x86_64" | null;
  desktopUpdates: boolean;
  legacyWpf: boolean;
  androidPractice: boolean;
};

function provisionalCapabilities(userAgent: string): PlatformCapabilities {
  const windows = /Windows/i.test(userAgent) && !/Android/i.test(userAgent);
  return { windowsShell: windows, macosShell: false, macosUpdateArch: null, desktopUpdates: windows, legacyWpf: windows,
    androidPractice: /Android/i.test(userAgent) };
}

const PlatformContext = createContext(provisionalCapabilities(globalThis.navigator?.userAgent ?? ""));

export function PlatformProvider({ children }: PropsWithChildren) {
  const initial = useContext(PlatformContext);
  const [capabilities, setCapabilities] = useState(initial);
  useEffect(() => {
    let cancelled = false;
    void invoke<PlatformCapabilities>("platform_capabilities").then((value) => {
      if (!cancelled && value && typeof value.androidPractice === "boolean") setCapabilities(value);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    if (!capabilities.androidPractice) return;
    document.documentElement.dataset.platform = "android";
    const dispose = installAndroidLifecycle();
    const disposeViewport = installAndroidOverlayViewport();
    return () => { disposeViewport(); delete document.documentElement.dataset.platform; dispose(); };
  }, [capabilities.androidPractice]);
  return <PlatformContext.Provider value={capabilities}>{children}</PlatformContext.Provider>;
}

export function usePlatform(): PlatformCapabilities {
  return useContext(PlatformContext);
}
