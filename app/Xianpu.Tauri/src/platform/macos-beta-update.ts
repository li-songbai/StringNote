export const MACOS_UPDATE_MANIFEST = "https://li-songbai.github.io/StringNote/updates/macos.json";
const GITHUB_RELEASE = "https://github.com/li-songbai/StringNote/releases";
const MAX_MANIFEST_BYTES = 16_384;
export type MacUpdateArch = "arm64" | "x86_64";
type MacAsset = { url: string; sha256: string; tag: string };
export type MacUpdateResult =
  | { kind: "current" | "older"; version: string }
  | { kind: "newer"; version: string; url: string; sha256: string; notesUrl: string };

export class MacUpdateManifestError extends Error {}

function stableParts(value: unknown): number[] {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}(?![\s\S])/.test(value)) {
    throw new MacUpdateManifestError("Invalid version");
  }
  return value.split(".").map(Number);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new MacUpdateManifestError("Invalid manifest object");
  }
  return value as Record<string, unknown>;
}

function assetFor(value: unknown, version: string, arch: MacUpdateArch): MacAsset {
  const { url, sha256 } = record(value);
  const tag = [`v${version}`, `macos-v${version}`].find((candidate) =>
    url === `${GITHUB_RELEASE}/download/${candidate}/StringNote-macOS-${version}-${arch}.dmg`);
  if (!tag || typeof url !== "string" || typeof sha256 !== "string" || !/^[a-f0-9]{64}(?![\s\S])/.test(sha256)) {
    throw new MacUpdateManifestError("Invalid official asset");
  }
  return { url, sha256, tag };
}

export function readMacBetaUpdate(value: unknown, installedVersion: string, arch: MacUpdateArch): MacUpdateResult {
  const m = record(value);
  if (m.schemaVersion !== 1 || m.channel !== "beta" || typeof m.version !== "string") {
    throw new MacUpdateManifestError("Unexpected update channel or schema");
  }
  const offered = stableParts(m.version);
  const installed = stableParts(installedVersion);
  const assets = record(m.assets);
  const downloads = { arm64: assetFor(assets.arm64, m.version, "arm64"), x86_64: assetFor(assets.x86_64, m.version, "x86_64") };
  if (downloads.arm64.tag !== downloads.x86_64.tag) throw new MacUpdateManifestError("Mixed release tags");
  if (arch !== "arm64" && arch !== "x86_64") throw new MacUpdateManifestError("Unsupported architecture");
  for (let i = 0; i < offered.length; i++) {
    if (offered[i] > installed[i]) {
      const { url, sha256, tag } = downloads[arch];
      return { kind: "newer", version: m.version, url, sha256, notesUrl: `${GITHUB_RELEASE}/tag/${tag}` };
    }
    if (offered[i] < installed[i]) return { kind: "older", version: m.version };
  }
  return { kind: "current", version: m.version };
}

async function parseResponse(response: Response): Promise<unknown> {
  if (!response.ok || response.redirected) throw new Error("Cannot fetch macOS update manifest");
  const reader = response.body?.getReader();
  if (!reader) throw new MacUpdateManifestError("Missing manifest body");
  const decoder = new TextDecoder();
  let total = 0;
  let json = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_MANIFEST_BYTES) throw new MacUpdateManifestError("Oversized update manifest");
      json += decoder.decode(value, { stream: true });
    }
    json += decoder.decode();
    try { return JSON.parse(json) as unknown; }
    catch { throw new MacUpdateManifestError("Invalid JSON"); }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function checkMacBetaUpdate(
  installedVersion: string, arch: MacUpdateArch, request: typeof fetch = globalThis.fetch,
): Promise<MacUpdateResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await request(MACOS_UPDATE_MANIFEST, {
      signal: controller.signal, credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
    });
    return readMacBetaUpdate(await parseResponse(response), installedVersion, arch);
  } finally {
    clearTimeout(timer);
  }
}
