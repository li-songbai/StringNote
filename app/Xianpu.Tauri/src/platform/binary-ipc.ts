import { invoke, type InvokeOptions } from "@tauri-apps/api/core";
import { encodeBinaryBase64Payload } from "../api/binary-framing";
import { isAndroidUi } from "./android";

export function invokeBinary<T>(command: string, bytes: Uint8Array | ArrayBuffer, options?: InvokeOptions): Promise<T> {
  if (!isAndroidUi()) return invoke<T>(command, bytes, options);
  // Keep Android's postMessage payload compact via chunked base64 envelope.
  return invoke<T>(command, { ...encodeBinaryBase64Payload(bytes) }, options);
}
