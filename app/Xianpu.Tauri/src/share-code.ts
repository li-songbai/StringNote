import type { Score } from "./score";

export const SHARE_PREFIX = "XIANPU://gz/";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_KEYWORD = "StringNoteScore";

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

async function gzipBytes(input: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream("gzip");
  const writer = stream.writable.getWriter();
  await writer.write(new Uint8Array(input));
  await writer.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

async function gunzipBytes(input: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream("gzip");
  const writer = stream.writable.getWriter();
  await writer.write(new Uint8Array(input));
  await writer.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

function encodeStealthBytes(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) {
    out += String.fromCodePoint(b < 16 ? 0xfe00 + b : 0xe0100 + (b - 16));
  }
  return out;
}

function decodeStealthBytes(text: string): Uint8Array | null {
  const bytes: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xfe00 && cp <= 0xfe0f) bytes.push(cp - 0xfe00);
    else if (cp >= 0xe0100 && cp <= 0xe01ef) bytes.push(16 + (cp - 0xe0100));
  }
  return bytes.length > 8 ? new Uint8Array(bytes) : null;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export async function encodeShareToken(score: Score): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(score));
  const compressed = await gzipBytes(json);
  return SHARE_PREFIX + toBase64Url(compressed);
}

export async function encodeStealthMessage(score: Score): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(score));
  const compressed = await gzipBytes(json);
  const title = score.Title?.trim() || "未命名曲谱";
  const artist = score.Artist?.trim() ? ` - ${score.Artist.trim()}` : "";
  const key = score.SelectedKey || score.OriginalKey || "";
  const meta = [key ? `${key}调` : "", score.Capo ? `变调夹${score.Capo}` : ""].filter(Boolean).join(" · ");
  const stealth = encodeStealthBytes(compressed);
  return `🎸${stealth}《${title}${artist}》${meta ? `（${meta}）` : ""}\n复制整条消息，打开「弦笺 · 分享口令」即可一键导入可编辑曲谱。`;
}

export async function decodeShareInput(text: string): Promise<Score> {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("请先粘贴弦笺分享口令或隐形分享消息。");

  const stealth = decodeStealthBytes(trimmed);
  if (stealth) {
    const json = new TextDecoder().decode(await gunzipBytes(stealth));
    return JSON.parse(json) as Score;
  }

  const idx = trimmed.indexOf(SHARE_PREFIX);
  if (idx >= 0) {
    const token = trimmed.slice(idx + SHARE_PREFIX.length).split(/\s+/)[0];
    const json = new TextDecoder().decode(await gunzipBytes(fromBase64Url(token)));
    return JSON.parse(json) as Score;
  }

  if (trimmed.includes("XIANPU://v1/") || trimmed.includes("XIANPU://v2/")) {
    throw new Error("检测到旧版 WPF Brotli 口令，请用 .xianpu.json 或 .xianpu.zip 导入，或在 Tauri 版重新生成口令。");
  }

  throw new Error("未识别到有效的弦笺分享口令。");
}

export async function embedScoreInPng(png: Uint8Array, score: Score): Promise<Uint8Array> {
  if (png.length < 20 || PNG_SIGNATURE.some((b, i) => png[i] !== b)) return png;
  const token = await encodeShareToken(score);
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
