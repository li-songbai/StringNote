import { isTauri } from "@tauri-apps/api/core";
import { invokeBinary } from "./platform/binary-ipc";
import type { Score } from "./score";

export const SHARE_PREFIX = "XIANPU://gz/";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_KEYWORD = "StringNoteScore";
// Same ceiling as native score import and the fallback IPC.
const MAX_SHARE_BYTES = 64 * 1024 * 1024;
const SHARE_SIZE_ERROR = "曲谱分享口令超过 64 MiB，建议改用曲谱文件。";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  const normalized = text.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function transformShareGzip(input: Uint8Array, decompress: boolean): Promise<Uint8Array> {
  if (input.byteLength > MAX_SHARE_BYTES) throw new Error(SHARE_SIZE_ERROR);
  const GzipStream = decompress ? globalThis.DecompressionStream : globalThis.CompressionStream;
  let gzip: CompressionStream | DecompressionStream | undefined;
  if (typeof GzipStream === "function") {
    try { gzip = new GzipStream("gzip"); }
    catch { /* Older WebKit may expose the interface without gzip support. */ }
  }
  if (!gzip) {
    if (!isTauri()) throw new Error("此浏览器不支持 gzip 分享口令，请使用弦笺应用或更新浏览器。");
    const bytes = await invokeBinary<ArrayBuffer>(decompress ? "decompress_share_gzip" : "compress_share_gzip", input);
    return new Uint8Array(bytes);
  }
  const reader = new Blob([new Uint8Array(input)]).stream().pipeThrough(gzip).getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_SHARE_BYTES) {
        // Stop decoding without trusting an advertised size in the gzip footer.
        void reader.cancel().catch(() => undefined);
        throw new Error(SHARE_SIZE_ERROR);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function encodeStealthBytes(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) {
    out += String.fromCodePoint(b < 16 ? 0xfe00 + b : 0xe0100 + (b - 16));
  }
  return out;
}

function decodeStealthBytes(text: string): Uint8Array | null {
  const bytes = new Uint8Array(Math.min(text.length, MAX_SHARE_BYTES));
  let length = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const value = cp >= 0xfe00 && cp <= 0xfe0f ? cp - 0xfe00
      : cp >= 0xe0100 && cp <= 0xe01ef ? 16 + (cp - 0xe0100) : -1;
    if (value < 0) continue;
    if (length === bytes.length) throw new Error(SHARE_SIZE_ERROR);
    bytes[length++] = value;
  }
  return length > 8 ? bytes.subarray(0, length) : null;
}

const legacyStealthHeader = encodeStealthBytes(Uint8Array.of(0x58, 0x50));
function legacyStealthEnvelope(text: string) {
  for (const match of text.matchAll(/[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]+/gu)) {
    const header = match[0].indexOf(legacyStealthHeader);
    if (header < 0 || [...match[0].slice(0, header)].length > 2) continue;
    const payload = match[0].slice(header);
    if (payload.length > 512 * 1024) throw new Error("旧版口令超过可导入的大小。");
    const bytes = decodeStealthBytes(payload);
    if (bytes && bytes.length >= 10) return bytes;
  }
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export async function writeShareClipboard(getText: () => Promise<string>, macosShell: boolean): Promise<void> {
  const clipboard = navigator.clipboard;
  if (!clipboard) throw new Error("系统剪贴板不可用。可以改发二维码名片卡或曲谱文件。");
  try {
    if (macosShell && typeof globalThis.ClipboardItem === "function" && typeof clipboard.write === "function") {
      // WKWebView checks user activation when write() starts, not when the
      // asynchronously compressed text becomes available.
      const data = getText().then((text) => new Blob([text], { type: "text/plain" }));
      void data.catch(() => undefined); // The system can reject before reading the item.
      await Promise.all([data, clipboard.write([new ClipboardItem({ "text/plain": data })])]);
    } else {
      await clipboard.writeText(await getText());
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError") {
      throw new Error("系统未允许复制口令。可以重试，或改发二维码名片卡。");
    }
    throw error;
  }
}

function compressScore(score: Score) {
  return transformShareGzip(new TextEncoder().encode(JSON.stringify(score)), false);
}

export async function encodeShareToken(score: Score): Promise<string> {
  return SHARE_PREFIX + toBase64Url(await compressScore(score));
}

function stealthCaption(score: Score) {
  const title = score.Title?.trim() || "未命名曲谱";
  const artist = score.Artist?.trim() ? ` - ${score.Artist.trim()}` : "";
  const key = score.SelectedKey || score.OriginalKey || "";
  const meta = [key ? `${key}调` : "", score.Capo ? `变调夹${score.Capo}` : ""].filter(Boolean).join(" · ");
  return `《${title}${artist}》${meta ? `（${meta}）` : ""}\n复制整条消息，打开「弦笺 · 分享口令」即可一键导入可编辑曲谱。`;
}

export async function encodeStealthMessage(score: Score): Promise<string> {
  return "🎸" + encodeStealthBytes(await compressScore(score)) + stealthCaption(score);
}

// Compute both UTF-16 lengths from one gzip payload. Avoid constructing large
// clipboard strings until the user chooses a format; never shorten the score.
export async function prepareShare(score: Score, tokenBudget?: number) {
  const input = new TextEncoder().encode(JSON.stringify(score));
  const tokenSize = (bytes: Uint8Array) => SHARE_PREFIX.length + Math.ceil(bytes.length * 4 / 3);
  let compressed = await transformShareGzip(input, false);
  // Preserve the current format and payload. Try stronger compression only
  // when it might turn an oversized chat QR into a single readable QR.
  if (tokenBudget !== undefined && tokenSize(compressed) > tokenBudget
    && input.byteLength <= 256 * 1024 && isTauri()) {
    try {
      const best = new Uint8Array(await invokeBinary<ArrayBuffer>("compress_share_gzip", input, {
        headers: { "x-stringnote-compact": "1" },
      }));
      if (best.length > 0 && best.length < compressed.length) compressed = best;
    } catch { /* The standard token or file option remains available. */ }
  }
  const caption = stealthCaption(score);
  let stealthLength = "🎸".length + caption.length;
  for (const b of compressed) stealthLength += b < 16 ? 1 : 2;
  return {
    tokenLength: tokenSize(compressed),
    stealthLength,
    token: () => SHARE_PREFIX + toBase64Url(compressed),
    stealth: () => "🎸" + encodeStealthBytes(compressed) + caption,
  };
}

export async function decodeShareInput(text: string): Promise<Score> {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("请先粘贴弦笺分享口令或隐形分享消息。");

  const legacyStealth = trimmed.includes(legacyStealthHeader) ? legacyStealthEnvelope(trimmed) : undefined;
  if (legacyStealth) return invokeBinary<Score>("decode_share_v2", legacyStealth);

  const stealth = trimmed.includes(stealthGzipHeader) ? decodeStealthBytes(trimmed) : null;
  if (stealth) {
    const json = new TextDecoder().decode(await transformShareGzip(stealth, true));
    return JSON.parse(json) as Score;
  }

  const idx = trimmed.indexOf(SHARE_PREFIX);
  if (idx >= 0) {
    const token = trimmed.slice(idx + SHARE_PREFIX.length).split(/\s+/)[0];
    if (token.length > Math.ceil(MAX_SHARE_BYTES * 4 / 3)) throw new Error(SHARE_SIZE_ERROR);
    const json = new TextDecoder().decode(await transformShareGzip(fromBase64Url(token), true));
    return JSON.parse(json) as Score;
  }

  const legacy = trimmed.match(/XIANPU:\/\/v([12])\/([A-Za-z0-9_-]+)/);
  if (legacy) {
    if (legacy[2].length > Math.ceil(256 * 1024 * 4 / 3)) throw new Error("旧版口令超过可导入的大小。");
    return invokeBinary<Score>(legacy[1] === "2" ? "decode_share_v2" : "decode_share_v1", fromBase64Url(legacy[2]));
  }

  if (trimmed.includes("【弦笺曲谱】")) {
    throw new Error("没有读到完整的隐藏口令。请复制原始整条消息，或让分享者发送 XIANPU:// 口令。");
  }
  throw new Error("未识别到有效的弦笺分享口令。");
}

const stealthGzipHeader = encodeStealthBytes(Uint8Array.of(0x1f, 0x8b, 0x08));

export function looksLikeShareInput(text: string): boolean {
  return text.includes(stealthGzipHeader) || text.includes(legacyStealthHeader) || [SHARE_PREFIX, "XIANPU://v1/", "XIANPU://v2/"]
    .some((prefix) => text.includes(prefix));
}

export async function embedScoreInPng(png: Uint8Array, score: Score, preparedToken?: string): Promise<Uint8Array> {
  if (png.length < 20 || PNG_SIGNATURE.some((b, i) => png[i] !== b)) return png;
  const token = preparedToken ?? await encodeShareToken(score);
  const keyword = new TextEncoder().encode(PNG_KEYWORD);
  const value = new TextEncoder().encode(token);
  const dataLen = keyword.length + 1 + value.length;
  const typeBytes = new TextEncoder().encode("tEXt");

  const chunk = new Uint8Array(12 + dataLen);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, dataLen, false);
  chunk.set(typeBytes, 4);
  chunk.set(keyword, 8);
  chunk[8 + keyword.length] = 0;
  chunk.set(value, 8 + keyword.length + 1);
  view.setUint32(8 + dataLen, crc32(chunk.subarray(4, 8 + dataLen)), false);

  // Insert right before the final IEND chunk (last 12 bytes)
  const insertPos = png.length - 12;
  const result = new Uint8Array(png.length + chunk.length);
  result.set(png.subarray(0, insertPos), 0);
  result.set(chunk, insertPos);
  result.set(png.subarray(insertPos), insertPos + chunk.length);
  return result;
}

export async function extractScoreFromPng(png: Uint8Array): Promise<Score | null> {
  if (png.length < 20 || PNG_SIGNATURE.some((b, i) => png[i] !== b)) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let pos = 8;
  while (pos + 12 <= png.length) {
    const len = view.getUint32(pos, false);
    const type = String.fromCharCode(png[pos + 4], png[pos + 5], png[pos + 6], png[pos + 7]);
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > png.length) break;
    if (type === "tEXt") {
      const zero = png.indexOf(0, dataStart);
      if (zero > dataStart && zero < dataEnd) {
        const keyword = new TextDecoder().decode(png.subarray(dataStart, zero));
        if (keyword === PNG_KEYWORD) {
          const text = new TextDecoder().decode(png.subarray(zero + 1, dataEnd));
          return decodeShareInput(text);
        }
      }
    }
    pos = dataEnd + 4;
  }
  return null;
}
