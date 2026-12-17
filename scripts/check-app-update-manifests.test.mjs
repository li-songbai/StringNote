import test from 'node:test';
import assert from 'node:assert/strict';
import { checkUpdateManifest, readPublishedManifest } from './check-app-update-manifests.mjs';

const publishedAndroid = readPublishedManifest('android');
const publishedMac = readPublishedManifest('macos');
const android = generateUpdateManifest('android', releaseFor('v2.0.3', false, ['StringNote-Android-2.0.3-arm64.apk']), 2000300);
const macos = generateUpdateManifest('macos', releaseFor('macos-v2.0.3', true, ['StringNote-macOS-2.0.3-arm64.dmg', 'StringNote-macOS-2.0.3-x86_64.dmg']));
test('validates current public Android and macOS manifests', () => {
  assert.equal(checkUpdateManifest('android', publishedAndroid), publishedAndroid);
  assert.equal(checkUpdateManifest('macos', publishedMac), publishedMac);
});

test('allows standalone platform tags, but not a cross-version or non-official URL', () => {
  assert.doesNotThrow(() => checkUpdateManifest('android', {
    ...android, url: android.url.replace('/download/v', '/download/android-v'),
  }));
  assert.throws(() => checkUpdateManifest('android', { ...android, url: android.url.replace('github.com', 'gitee.com') }), /artifact URL/);
  assert.throws(() => checkUpdateManifest('android', { ...android, url: android.url.replace('/download/v' + android.version, '/download/v0.0.1') }), /artifact URL/);
});

test('rejects wrong Android channel, package, architecture, versionCode and digest', () => {
  for (const override of [{ channel: 'beta' }, { packageId: 'other' }, { architecture: 'x86_64' }, { versionCode: 0 }, { versionCode: 1.1 }, { sha256: 'not-a-digest' }]) {
    assert.throws(() => checkUpdateManifest('android', { ...android, ...override }));
  }
});

test('rejects a missing or wrong macOS architecture and a stable channel', () => {
  const assets = macos.assets;
  assert.throws(() => checkUpdateManifest('macos', { ...macos, assets: { arm64: assets.arm64 } }), /both architectures/);
  assert.throws(() => checkUpdateManifest('macos', { ...macos, assets: { ...assets, x86_64: assets.arm64 } }), /artifact URL/);
  assert.throws(() => checkUpdateManifest('macos', { ...macos, channel: 'stable' }), /Beta/);
});

import { generateUpdateManifest, requireForwardUpdate } from './prepare-app-update-manifest.mjs';

function releaseFor(tag, prerelease, files) {
  return {
    tag_name: tag, draft: false, prerelease, published_at: '2026-12-16T13:00:00Z',
    assets: files.map((name) => ({
      name, state: 'uploaded', size: 100, digest: 'sha256:' + 'a'.repeat(64),
      browser_download_url: 'https://github.com/li-songbai/StringNote/releases/download/' + tag + '/' + name,
    })),
  };
}

test('generates only from matching published release metadata', () => {
  const release = releaseFor('android-v2.0.4', false, ['StringNote-Android-2.0.4-arm64.apk']);
  const next = generateUpdateManifest('android', release, 2000400);
  assert.equal(next.version, '2.0.4');
  assert.doesNotThrow(() => requireForwardUpdate('android', android, next));
  assert.throws(() => generateUpdateManifest('android', { ...release, draft: true }, 2000400), /published GitHub/);
  assert.throws(() => generateUpdateManifest('android', { ...release, prerelease: true }, 2000400), /published GitHub/);
  assert.throws(() => generateUpdateManifest('android', { ...release, assets: [] }, 2000400), /unverified/);
  assert.throws(() => requireForwardUpdate('android', android, { ...next, versionCode: android.versionCode }), /reused/);
  assert.throws(() => requireForwardUpdate('android', android, { ...android, sha256: '0'.repeat(64) }), /replace/);
});

test('macOS standalone release must be Beta and include both exact DMGs', () => {
  const release = releaseFor('macos-v2.0.4', true, ['StringNote-macOS-2.0.4-arm64.dmg', 'StringNote-macOS-2.0.4-x86_64.dmg']);
  const next = generateUpdateManifest('macos', release);
  assert.doesNotThrow(() => requireForwardUpdate('macos', macos, next));
  assert.throws(() => generateUpdateManifest('macos', { ...release, prerelease: false }), /published GitHub/);
  assert.throws(() => generateUpdateManifest('macos', { ...release, assets: release.assets.slice(0, 1) }), /unverified/);
  assert.throws(() => requireForwardUpdate('macos', macos, { ...macos, version: '2.0.2' }), /go backwards/);
});
