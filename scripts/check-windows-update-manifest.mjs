// Validate without sending data anywhere. Staging checks shape/pairing; the
// manual stable-channel workflow additionally verifies the downloaded NSIS bytes.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const CHANNEL_BRANCH = "windows-update-channel";
export const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?$/;

const check = (ok, message) => { if (!ok) throw new Error(message); };
const decodeBase64 = (text, label) => {
  check(typeof text === "string" && text.length > 0 && text.length <= 8192
    && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text), `${label} is not valid base64`);
  return Buffer.from(text, "base64");
};

export function validateWindowsManifest({ version, repository, manifest, signature, pubkey, requireVersion = false }) {
  check(RELEASE_VERSION.test(version), "Invalid release version");
  check(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository), "Invalid GitHub repository");
  check(manifest?.version === version, "Manifest version does not match the release");
  check(typeof manifest.pub_date === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(manifest.pub_date)
    && Number.isFinite(Date.parse(manifest.pub_date)), "Invalid manifest publication date");
  const platforms = Object.keys(manifest.platforms ?? {});
  check(platforms.length === 1 && platforms[0] === "windows-x86_64", "Manifest must contain only Windows x64");
  const entry = manifest.platforms["windows-x86_64"];
  const filename = `StringNote-Setup-${version}-x64.exe`;
  const expected = `https://github.com/${repository}/releases/download/v${version}/${filename}`;
  check(entry?.url === expected, "Manifest URL must name this Windows installer on this GitHub release");
  const text = signature.trim();
  check(entry.signature === text, "Manifest signature does not match the .sig asset");

  const pubBytes = decodeBase64(pubkey, "Tauri public key");
  const sigBytes = decodeBase64(text, "Tauri updater signature");
  const pub = pubBytes.toString("utf8").trimEnd().split(/\r?\n/);
  const sig = sigBytes.toString("utf8").trimEnd().split(/\r?\n/);
  check(pub.length === 2 && pub[0].startsWith("untrusted comment: "), "Invalid minisign public key");
  check(sig.length === 4 && sig[0].startsWith("untrusted comment: ") && sig[2].startsWith("trusted comment: "), "Invalid minisign signature");
  const keyPacket = decodeBase64(pub[1], "Minisign public key packet");
  const sigPacket = decodeBase64(sig[1], "Minisign signature packet");
  check(keyPacket.length === 42 && keyPacket.subarray(0, 2).toString() === "Ed", "Invalid public key packet");
  check(sigPacket.length === 74 && ["Ed", "ED"].includes(sigPacket.subarray(0, 2).toString())
    && sigPacket.subarray(2, 10).equals(keyPacket.subarray(2, 10))
    && decodeBase64(sig[3], "Minisign trusted-comment signature").length === 64, "Signature key or format does not match this app");
  const versions = sig[2].slice("trusted comment: ".length).split("\t")
    .filter((field) => field.startsWith("version:")).map((field) => field.slice("version:".length));
  check(versions.length ? versions.length === 1 && versions[0] === version : !requireVersion, "Signature is not bound to this version");
  return { pubBytes, sigBytes };
}

// Used only for stable channel publication. Check the release metadata before
// accepting its manifest; minisign independently verifies the downloaded installer.
export function verifyPublicWindowsRelease(release, version, repository) {
  check(STABLE_VERSION.test(version) && release?.tag_name === `v${version}`
    && release.draft === false && release.prerelease === false && release.published_at,
    "Repository Latest is not the requested public Windows stable release");
  const prefix = `https://github.com/${repository}/releases/download/v${version}/`;
  const setup = `StringNote-Setup-${version}-x64.exe`;
  for (const name of [setup, `${setup}.sig`, "latest.json"]) {
    const assets = release.assets?.filter((asset) => asset?.name === name);
    check(assets?.length === 1 && assets[0].state === "uploaded" && assets[0].size > 0
      && assets[0].browser_download_url === prefix + name, `Required public asset not uploaded: ${name}`);
  }
}

export function stableVersionAtLeast(candidate, previous) {
  check(STABLE_VERSION.test(candidate) && STABLE_VERSION.test(previous), "Invalid stable version in channel");
  const a = candidate.split(".").map(BigInt);
  const b = previous.split(".").map(BigInt);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [version, repository, directory, mode, releasePath] = process.argv.slice(2);
  check(directory && (mode === "stage" || mode === "channel"), "Usage: VERSION OWNER/REPO DIR stage|channel [release.json]");
  const read = (name) => readFileSync(`${directory}/${name}`, "utf8");
  if (mode === "channel") verifyPublicWindowsRelease(JSON.parse(readFileSync(releasePath, "utf8")), version, repository);
  const config = JSON.parse(readFileSync("app/Xianpu.Tauri/src-tauri/tauri.conf.json", "utf8"));
  if (mode === "stage") check(config.version === version, "Tauri bundle version differs from the tag");
  const { pubBytes, sigBytes } = validateWindowsManifest({
    version, repository, manifest: JSON.parse(read("latest.json")),
    signature: read(`StringNote-Setup-${version}-x64.exe.sig`),
    pubkey: config.plugins.updater.pubkey, requireVersion: true,
  });
  if (mode === "channel") {
    writeFileSync(`${directory}/tauri.pub`, pubBytes);
    writeFileSync(`${directory}/setup.minisig`, sigBytes);
  }
  console.log(`Manifest validated: Windows x64 v${version}`);
}
