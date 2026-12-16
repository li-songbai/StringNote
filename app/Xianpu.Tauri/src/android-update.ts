import { invoke } from "@tauri-apps/api/core";

const downloadRoot = "https://github.com/li-songbai/StringNote/releases/download";
export type AndroidUpdate = { version: string; versionCode: number; androidOnly: boolean };

export function parseAndroidUpdate(payload: unknown, installedCode: number): AndroidUpdate | null {
  if (!Number.isSafeInteger(installedCode) || installedCode < 1) throw new Error("无法读取当前安装版本。");
  if (typeof payload !== "object" || payload === null) throw new Error("更新清单格式无效。");
  const { schemaVersion, packageId, channel, version, versionCode, architecture, url, sha256 } =
    payload as Record<string, unknown>;
  if (schemaVersion !== 1 || packageId !== "app.stringnote.desktop" || channel !== "stable" ||
      architecture !== "arm64" || typeof version !== "string" ||
      !/^(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})$/.test(version) ||
      typeof versionCode !== "number" || !Number.isSafeInteger(versionCode) ||
      versionCode < 1 || versionCode > 2_100_000_000 ||
      typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) ||
      ![`v${version}`, `android-v${version}`].some((tag) =>
        url === `${downloadRoot}/${tag}/StringNote-Android-${version}-arm64.apk`)) {
    throw new Error("更新清单不符合 Android 正式渠道。");
  }
  return versionCode > installedCode ? { version, versionCode, androidOnly: url === `${downloadRoot}/android-v${version}/StringNote-Android-${version}-arm64.apk` } : null;
}

export async function checkAndroidUpdate(): Promise<AndroidUpdate | null> {
  const result = await invoke<{ manifest: string; installedCode: number }>("android_update_manifest");
  return parseAndroidUpdate(JSON.parse(result.manifest) as unknown, result.installedCode);
}

export async function openAndroidUpdate(update: AndroidUpdate): Promise<void> {
  await invoke("open_android_update", { version: update.version, androidOnly: update.androidOnly });
}
