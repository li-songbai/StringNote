type ScoreExportFormat = "xianpu.json" | "xianpu.zip";

export function scoreExportExtension(format: ScoreExportFormat, macosShell: boolean) {
  if (macosShell) {
    return format === "xianpu.json"
      ? { suffix: "xianpu", filter: "xianpu" }
      : { suffix: "xianpupack", filter: "xianpupack" };
  }
  return { suffix: format, filter: format === "xianpu.json" ? "json" : "zip" };
}

export function isMacOpenShortcut(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">) {
  return event.key.toLowerCase() === "o" && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
}
