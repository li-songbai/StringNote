import { namedUpload, upload, type LibrarySummary } from "@/api/studio-types";
import { decodeShareInput, looksLikeShareInput } from "@/share-code";

export interface DuplicateImportPrompt {
  title: string;
  message: string;
}

export function stripScoreExtension(filename: string): string {
  return filename
    .replace(/\.(xianpu\.zip|xianpu\.json|xianpupack|xianpu|json|zip|lrc|txt|gp3|gp4|gp5|gpx|gp|png|jpe?g|webp)$/i, "")
    .trim();
}

export function extractTitleFromJsonBytes(bytes: Uint8Array, fallbackName: string): string {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { Title?: unknown; title?: unknown };
    const candidate = typeof parsed?.Title === "string"
      ? parsed.Title
      : typeof parsed?.title === "string"
        ? parsed.title
        : "";
    if (candidate.trim()) return candidate.trim();
  } catch {
    // Fall back to stripped filename when the file is malformed so the importer reports its own error.
  }
  return stripScoreExtension(fallbackName);
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream !== "function") return null;
  try {
    const stream = new DecompressionStream("deflate-raw");
    const writer = stream.writable.getWriter();
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    const writePromise = writer.write(copy).then(() => writer.close()).then(() => true, () => false);
    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
        if (total > 2 * 1024 * 1024) {
          await reader.cancel();
          return null;
        }
      }
    }
    if (!await writePromise) return null;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  } catch {
    return null;
  }
}

/** Best-effort ZIP preflight for `.xianpu.zip` / `.xianpupack` to inspect `song.xianpu.json` title before import. */
export async function extractTitleFromPracticePackZip(bytes: Uint8Array, fallbackName: string): Promise<string> {
  const fallback = stripScoreExtension(fallbackName);
  if (bytes.byteLength < 30) return fallback;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  let entries = 0;
  while (offset + 30 <= bytes.byteLength && entries < 16) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    if (dataStart > bytes.byteLength) break;
    const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen));
    if ((flags & 0x08) !== 0 || compressedSize > 2 * 1024 * 1024 || dataStart + compressedSize > bytes.byteLength) {
      break;
    }
    if (name.replace(/^[\\/]+/, "").toLowerCase() === "song.xianpu.json") {
      const slice = bytes.subarray(dataStart, dataStart + compressedSize);
      const raw = method === 0 ? slice : method === 8 ? await inflateRawBytes(slice) : null;
      return raw ? extractTitleFromJsonBytes(raw, fallbackName) : fallback;
    }
    offset = dataStart + compressedSize;
    entries += 1;
  }
  return fallback;
}

export async function findExactTitleMatches(
  incomingTitle: string,
  searchLibrary: (query: string) => Promise<LibrarySummary[]>,
): Promise<LibrarySummary[]> {
  const normalized = incomingTitle.trim().toLowerCase();
  if (!normalized) return [];
  const rows = await searchLibrary(incomingTitle.trim());
  return rows.filter((row) => row.title.trim().toLowerCase() === normalized);
}

export function buildDuplicateImportConfirm(params: {
  sourceLabel: string;
  incomingTitle: string;
  hasBacking: boolean;
  existing: readonly LibrarySummary[];
}): DuplicateImportPrompt {
  const { sourceLabel, incomingTitle, hasBacking, existing } = params;
  const listed = existing.slice(0, 3).map((row) => {
    const meta = [row.artist || "未知原唱", row.category || "未分类", row.has_backing ? "含伴奏" : "无伴奏"].join(" · ");
    return `• 《${row.title}》（${meta}）`;
  });
  const more = existing.length > 3 ? `\n• 以及另外 ${existing.length - 3} 首同名曲谱` : "";
  const sourceSuffix = hasBacking ? "（含伴奏练琴包）" : "";
  return {
    title: "发现同名曲谱",
    message:
      `来源：${sourceLabel}${sourceSuffix}\n`
      + `曲库中已有 ${existing.length} 首同名曲谱《${incomingTitle}》：\n`
      + `${listed.join("\n")}${more}\n\n`
      + "弦笺不会仅凭同名覆盖原有曲谱。点击「确定」将保留两份（作为新曲谱存入曲库，原曲与原伴奏保持不变）；点击「取消」则放弃本次导入。",
  };
}

export async function confirmDuplicateImportIfNeeded(params: {
  sourceLabel: string;
  incomingTitle: string;
  hasBacking: boolean;
  searchLibrary: (query: string) => Promise<LibrarySummary[]>;
  confirmFn: (message: string, title: string) => Promise<boolean>;
}): Promise<boolean> {
  const existing = await findExactTitleMatches(params.incomingTitle, params.searchLibrary);
  if (!existing.length) return true;
  const prompt = buildDuplicateImportConfirm({
    sourceLabel: params.sourceLabel,
    incomingTitle: params.incomingTitle.trim(),
    hasBacking: params.hasBacking,
    existing,
  });
  return params.confirmFn(prompt.message, prompt.title);
}

export async function precheckJsonImportFile(file: File): Promise<{ bytes: ArrayBuffer; isLegacy: boolean; title: string }> {
  const bytes = await upload(file, 64);
  const view = new Uint8Array(bytes);
  let document: unknown;
  try {
    document = JSON.parse(new TextDecoder().decode(view));
  } catch {
    // Let the shared importer report the same format error as a native file open.
  }
  const isLegacy = Boolean(
    document && typeof document === "object" && (Object.hasOwn(document, "Songs") || Object.hasOwn(document, "songs")),
  );
  return { bytes, isLegacy, title: extractTitleFromJsonBytes(view, file.name) };
}

export async function prepareGenericImportFile(file: File): Promise<{
  kind: "score" | "lyrics";
  bytes: ArrayBuffer | Uint8Array;
  title: string;
  isPack: boolean;
}> {
  const lyric = /\.(lrc|txt)$/i.test(file.name);
  const isPack = /\.(zip|xianpupack)$/i.test(file.name);
  const bytes = await upload(file, lyric ? 2 : 64);
  if (lyric) {
    const text = new TextDecoder().decode(bytes);
    if (/\.txt$/i.test(file.name) && (looksLikeShareInput(text) || text.includes("【弦笺曲谱】"))) {
      const score = await decodeShareInput(text);
      return { kind: "score", bytes: new TextEncoder().encode(JSON.stringify(score)), title: score.Title || stripScoreExtension(file.name), isPack: false };
    }
    const title = file.name.slice(0, -4);
    return { kind: "lyrics", bytes: namedUpload(title, bytes), title, isPack: false };
  }
  const title = isPack
    ? await extractTitleFromPracticePackZip(new Uint8Array(bytes), file.name)
    : extractTitleFromJsonBytes(new Uint8Array(bytes), file.name);
  return { kind: "score", bytes, title, isPack };
}
