import assert from "node:assert/strict";
import {
  MACOS_UPDATE_MANIFEST, MacUpdateManifestError, checkMacBetaUpdate, readMacBetaUpdate,
} from "../src/platform/macos-beta-update.ts";

const github = "https://github.com/li-songbai/StringNote/releases";
const fixture = (version: string, tag = `v${version}`) => ({
  schemaVersion: 1, channel: "beta", version,
  assets: Object.fromEntries(["arm64", "x86_64"].map((arch) => [
    arch, { url: `${github}/download/${tag}/StringNote-macOS-${version}-${arch}.dmg`, sha256: "a".repeat(64) },
  ])),
});
const beta = fixture("2.10.0");
for (const arch of ["arm64", "x86_64"] as const) {
  const update = readMacBetaUpdate(beta, "2.9.9", arch);
  assert.equal(update.kind, "newer");
  if (update.kind === "newer") assert.equal(update.url, beta.assets[arch].url);
}
assert.equal(readMacBetaUpdate(beta, "2.11.0", "arm64").kind, "older");
assert.equal(readMacBetaUpdate(beta, "2.10.0", "arm64").kind, "current");
const isolated = readMacBetaUpdate(fixture("2.10.0", "macos-v2.10.0"), "2.9.9", "x86_64");
assert.ok(isolated.kind === "newer" && isolated.notesUrl.endsWith("/tag/macos-v2.10.0"));
assert.throws(() => readMacBetaUpdate({ ...beta, channel: "stable" }, "2.9.9", "arm64"), MacUpdateManifestError);
assert.throws(() => readMacBetaUpdate(fixture("02.10.0"), "2.9.9", "arm64"), MacUpdateManifestError);
assert.throws(() => readMacBetaUpdate(fixture("2.10.0\n"), "2.9.9", "arm64"), MacUpdateManifestError);
for (const url of ["https://example.com/arm64.dmg", beta.assets.arm64.url + "?other=1", beta.assets.x86_64.url]) {
  const wrong = { ...beta, assets: { ...beta.assets, arm64: { ...beta.assets.arm64, url } } };
  assert.throws(() => readMacBetaUpdate(wrong, "2.9.9", "arm64"), MacUpdateManifestError);
}
const mixed = fixture("2.10.0", "macos-v2.10.0");
mixed.assets.arm64 = beta.assets.arm64;
assert.throws(() => readMacBetaUpdate(mixed, "2.9.9", "arm64"), MacUpdateManifestError);

async function transportTests() {
  const result = await checkMacBetaUpdate("2.9.9", "arm64", async (url, init) => {
    assert.equal(url, MACOS_UPDATE_MANIFEST);
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.redirect, "error");
    return new Response(JSON.stringify(beta));
  });
  assert.equal(result.kind, "newer");
  await assert.rejects(() => checkMacBetaUpdate("2.9.9", "arm64", async () => new Response("{")), MacUpdateManifestError);
  await assert.rejects(() => checkMacBetaUpdate("2.9.9", "arm64", async () => new Response(" ".repeat(16385))), MacUpdateManifestError);
  await assert.rejects(() => checkMacBetaUpdate("2.9.9", "arm64", async () => new Response("error", { status: 404 })));
  console.log("MACOS_BETA_UPDATE_PASS");
}

void transportTests();
