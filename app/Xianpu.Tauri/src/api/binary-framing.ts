/**
 * Pure, React-free and WebView-free binary IPC framing & header helpers.
 *
 * Shared by both production Tauri command adapters and Node-side Rust<->TS
 * IPC contract tests so desktop raw binary uploads and Android `binaryBase64`
 * fallback envelopes never drift from Rust `commands/mod.rs` & `backing_bind.rs`.
 */

import type { ScoreRevision } from "./score-types";

export const ACTIVATION_SEQ_HEADER = "x-activation-seq";
export const SCORE_ID_HEADER = "x-score-id";
export const SCORE_REVISION_HEADER = "x-score-revision";

export type ActivationHeaders = {
  [ACTIVATION_SEQ_HEADER]: string;
};

export type AttachBackingHeaders = {
  [SCORE_ID_HEADER]: string;
  [SCORE_REVISION_HEADER]: string;
};

export interface DeckBridgeTarget {
  id: string;
  revision: number;
}

export interface DeckBridgeHeader {
  filename: string;
  target: DeckBridgeTarget | null;
  loopRange: [number, number] | null;
  speed?: number | null;
  tonic?: number | null;
  minor: boolean;
}

export interface AndroidBinaryEnvelope {
  binaryBase64: string;
}

export function activationHeaders(activationSeq?: number): ActivationHeaders | undefined {
  if (activationSeq === undefined) return undefined;
  if (!Number.isSafeInteger(activationSeq) || activationSeq < 0) {
    throw new Error("曲谱切换序号无效。");
  }
  return { [ACTIVATION_SEQ_HEADER]: String(activationSeq) };
}

export function attachBackingHeaders(target: ScoreRevision): AttachBackingHeaders {
  return {
    [SCORE_ID_HEADER]: target.id,
    [SCORE_REVISION_HEADER]: String(target.revision),
  };
}

export function encodeNamedBinaryFrame(prefix: string, bytes: ArrayBuffer | Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(prefix.replaceAll("\0", ""));
  const body = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const payload = new Uint8Array(head.length + 1 + body.byteLength);
  payload.set(head);
  payload.set(body, head.length + 1);
  return payload;
}

export function buildLyricsUploadFrame(title: string, bytes: ArrayBuffer | Uint8Array): Uint8Array {
  return encodeNamedBinaryFrame(title, bytes);
}

export function buildAttachBackingFrame(filename: string, bytes: ArrayBuffer | Uint8Array): Uint8Array {
  return encodeNamedBinaryFrame(filename, bytes);
}

export function buildDeckBridgeFrame(header: DeckBridgeHeader, bytes: ArrayBuffer | Uint8Array): Uint8Array {
  const normalized: DeckBridgeHeader = {
    filename: header.filename,
    target: header.target ? { id: header.target.id, revision: header.target.revision } : null,
    loopRange: header.loopRange,
    ...(header.speed !== undefined ? { speed: header.speed } : {}),
    tonic: header.tonic ?? null,
    minor: header.minor,
  };
  return encodeNamedBinaryFrame(JSON.stringify(normalized), bytes);
}

export function encodeBinaryBase64Payload(bytes: ArrayBuffer | Uint8Array): AndroidBinaryEnvelope {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const pieces: string[] = [];
  const batch = 12 * 1024;
  for (let offset = 0; offset < input.length; offset += batch) {
    pieces.push(btoa(String.fromCharCode(...input.subarray(offset, offset + batch))));
  }
  return { binaryBase64: pieces.join("") };
}
