import { invoke, type InvokeOptions } from "@tauri-apps/api/core";
import { isAndroidUi } from "./android";

export function invokeBinary<T>(command: string, bytes: Uint8Array | ArrayBuffer, options?: InvokeOptions): Promise<T> {
  if (!isAndroidUi()) return invoke<T>(command, bytes, options);
  const input = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
  // Keep Android's postMessage payload compact. Chunk the JS conversion without
  // passing a whole audio file as function arguments or a huge JSON number array.
  const pieces: string[] = [];
  const batch = 12 * 1024;
  for (let offset = 0; offset < input.length; offset += batch) {
    pieces.push(btoa(String.fromCharCode(...input.subarray(offset, offset + batch))));
  }
  return invoke<T>(command, { binaryBase64: pieces.join("") }, options);
}
