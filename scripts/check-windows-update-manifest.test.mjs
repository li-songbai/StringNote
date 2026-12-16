import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CHANNEL_BRANCH, stableVersionAtLeast, validateWindowsManifest, verifyPublicWindowsRelease } from "./check-windows-update-manifest.mjs";

const cfg = JSON.parse(readFileSync(new URL("../app/Xianpu.Tauri/src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const opts = { version: "2.3.4", repository: "li-songbai/StringNote", pubkey: cfg.plugins.updater.pubkey };
const base = `https://github.com/${opts.repository}/releases/download/v${opts.version}/`;
const setup = `StringNote-Setup-${opts.version}-x64.exe`;
const packet = Buffer.alloc(74);
packet.write("ED");
const pubPacket = Buffer.from(Buffer.from(opts.pubkey, "base64").toString("utf8").trim().split("\n")[1], "base64");
pubPacket.copy(packet, 2, 2, 10);
function envelope(version = opts.version) {
  // Deliberately non-cryptographic shape fixture. The live workflow invokes minisign.
  return Buffer.from(["untrusted comment: synthetic fixture", packet.toString("base64"),
    "trusted comment: timestamp:1\tfile:setup.exe" + (version ? `\tversion:${version}` : ""),
    Buffer.alloc(64).toString("base64")].join("\n")).toString("base64");
}
function manifest(signature = envelope()) {
  return { version: opts.version, pub_date: "2026-12-16T06:00:00Z", platforms: { "windows-x86_64": {
    signature, url: base + setup,
  } } };
}
function release() {
  return { tag_name: `v${opts.version}`, draft: false, prerelease: false, published_at: "2026-12-16T06:00:00Z",
    assets: [setup, `${setup}.sig`, "latest.json"].map((name) => ({ name, state: "uploaded", size: 42, browser_download_url: base + name })),
  };
}

test("stable channel is first without removing old clients' publication endpoint", () => {
  assert.deepEqual(cfg.plugins.updater.endpoints, [
    `https://raw.githubusercontent.com/${opts.repository}/${CHANNEL_BRANCH}/latest.json`,
    `https://github.com/${opts.repository}/releases/latest/download/latest.json`,
  ]);
});
test("checks expected installer, signature pairing and version binding", () => {
  const input = { ...opts, manifest: manifest(), signature: envelope(), requireVersion: true };
  assert.doesNotThrow(() => validateWindowsManifest(input));
  assert.throws(() => validateWindowsManifest({ ...input, version: "2.3.3" }), /version/);
  input.manifest.platforms["windows-x86_64"].url = base + "StringNote-Android-2.3.4-arm64.apk";
  assert.throws(() => validateWindowsManifest(input), /URL/);
  input.manifest = manifest();
  assert.throws(() => validateWindowsManifest({ ...input, signature: "" }), /signature/);
  const wrong = envelope("2.3.3");
  assert.throws(() => validateWindowsManifest({ ...input, signature: wrong, manifest: manifest(wrong) }), /bound/);
  const legacy = envelope("");
  assert.throws(() => validateWindowsManifest({ ...input, signature: legacy, manifest: manifest(legacy) }), /bound/);
  assert.doesNotThrow(() => validateWindowsManifest({ ...input, signature: legacy, manifest: manifest(legacy), requireVersion: false }));
});
test("only a public stable Windows release with all assets can be mirrored", () => {
  assert.doesNotThrow(() => verifyPublicWindowsRelease(release(), opts.version, opts.repository));
  for (const change of [{ draft: true }, { prerelease: true }, { tag_name: `android-v${opts.version}` }]) {
    assert.throws(() => verifyPublicWindowsRelease({ ...release(), ...change }, opts.version, opts.repository), /public Windows stable/);
  }
  const missingSignature = release();
  missingSignature.assets.splice(1, 1);
  assert.throws(() => verifyPublicWindowsRelease(missingSignature, opts.version, opts.repository), /not uploaded/);
  const badRedirect = release();
  badRedirect.assets[0].browser_download_url = base + "other.exe";
  assert.throws(() => verifyPublicWindowsRelease(badRedirect, opts.version, opts.repository), /not uploaded/);
});
test("stable channel version never goes backwards or accepts beta", () => {
  assert.equal(stableVersionAtLeast("2.10.1", "2.9.99"), true);
  assert.equal(stableVersionAtLeast("2.1.1", "2.1.1"), true);
  assert.equal(stableVersionAtLeast("2.9.99", "2.10.1"), false);
  assert.throws(() => stableVersionAtLeast("2.10.1-beta.1", "2.10.0"), /Invalid stable version/);
});
