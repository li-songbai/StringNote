import { getVersion } from "@tauri-apps/api/app";
import { version } from "../src-tauri/tauri.conf.json";

/** Build metadata is the fallback for browser previews and unavailable native bridges. */
export const buildAppVersion = version;

export function getAppVersion(): Promise<string> {
  return getVersion().catch(() => buildAppVersion);
}
