import assert from "node:assert/strict";
import { parseAndroidUpdate } from "../src/android-update";

const update = {
  schemaVersion: 1,
  packageId: "app.stringnote.desktop",
  channel: "stable",
  version: "2.0.4",
  versionCode: 2_000_400,
  architecture: "arm64",
  url: "https://github.com/li-songbai/StringNote/releases/download/v2.0.4/StringNote-Android-2.0.4-arm64.apk",
  sha256: "a1".repeat(32),
};
assert.deepEqual(parseAndroidUpdate(update, 2_000_300), { version: "2.0.4", versionCode: 2_000_400, androidOnly: false });
assert.equal(parseAndroidUpdate(update, 2_000_400), null);
assert.equal(parseAndroidUpdate(update, 2_000_401), null);
assert.equal(parseAndroidUpdate({ ...update, url: update.url.replace("/v2.0.4/", "/android-v2.0.4/") }, 2_000_300)?.androidOnly, true);
for (const changes of [
  { schemaVersion: 0 }, { packageId: "app.else" }, { channel: "beta" },
  { architecture: "x86_64" }, { versionCode: 2_000_400.5 }, { versionCode: 2_100_000_001 },
  { sha256: "nope" }, { version: "2.0.4-beta" },
  { url: update.url.replace("github.com", "github.com.invalid") },
  { url: update.url.replace("v2.0.4", "v2.0.5") }, { url: update.url + "?unsigned=1" },
]) {
  assert.throws(() => parseAndroidUpdate({ ...update, ...changes }, 2_000_300), /正式渠道/);
}
assert.throws(() => parseAndroidUpdate(update, 0), /当前安装版本/);
