type ScoreExportFormat = "xianpu.json" | "xianpu.zip";

export function scoreExportExtension(format: ScoreExportFormat, macosShell: boolean) {
  if (macosShell) {
    return format === "xianpu.json"
      ? { suffix: "xianpu", filter: "xianpu" }
      : { suffix: "xianpupack", filter: "xianpupack" };
  }
  return { suffix: format, filter: format === "xianpu.json" ? "json" : "zip" };
}

type ShortcutKeys = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

export function scoreClipboardShortcut(event: ShortcutKeys, macosShell: boolean): "c" | "v" | "d" | undefined {
  if (event.altKey || event.shiftKey || event.ctrlKey === event.metaKey || (event.metaKey && !macosShell)) return;
  const key = event.key.toLowerCase();
  return key === "c" || key === "v" || key === "d" ? key : undefined;
}

export function isMacOpenShortcut(event: ShortcutKeys) {
  return event.key.toLowerCase() === "o" && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
}
