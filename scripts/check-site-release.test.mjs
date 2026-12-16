import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifySiteRelease } from './check-site-release.mjs';

const home = readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
const download = readFileSync(new URL('../docs/download.html', import.meta.url), 'utf8');
const version = verifySiteRelease(home, download);
const stale = '0.0.1';

test('accepts the shipped set of all platform links', () => {
  assert.equal(verifySiteRelease(home, download), version);
});

test('rejects an old homepage label', () => {
  assert.throws(() => verifySiteRelease(home.replace('id="platform-summary">v' + version, 'id="platform-summary">v' + stale), download), /same stable version/);
});

test('rejects a stale Android binary URL and a mismatched Intel file', () => {
  assert.throws(() => verifySiteRelease(home, download.replace(/(https:\/\/github\.com[^"\s]+StringNote-Android-)\d+\.\d+\.\d+/, '$1' + stale)), /five platform downloads/);
  assert.throws(() => verifySiteRelease(home, download.replace(/(https:\/\/github\.com[^"\s]+)-x86_64\.dmg/, '$1-arm64.dmg')), /five platform downloads/);
});

test('rejects a stale release-notes link and a missing Beta label', () => {
  assert.throws(() => verifySiteRelease(home, download.replace('/releases/tag/v' + version, '/releases/tag/v' + stale)), /notes links/);
  assert.throws(() => verifySiteRelease(home, download.replace(version + ' Beta</span>', version + '</span>')), /Beta/);
});

const mirrorAndroid = 'https://gitee.com/li-songbai/stringnote/releases/download/v' + version + '/StringNote-Android-' + version + '-arm64.apk';
const githubAndroid = mirrorAndroid.replace('gitee.com/li-songbai/stringnote', 'github.com/li-songbai/StringNote');

test('Gitee is optional per asset, with GitHub always available', () => {
  const cleanFallback = download.split('\n').filter((line) => !line.includes(mirrorAndroid)).join('\n');
  assert.equal(verifySiteRelease(home, cleanFallback), version);
});

test('rejects a stale or misordered Gitee mirror', () => {
  const fallbackFirst = download.replace(mirrorAndroid, '__swap__').replace(githubAndroid, mirrorAndroid).replace('__swap__', githubAndroid);
  assert.throws(() => verifySiteRelease(home, fallbackFirst), /Gitee mirror/);
  assert.throws(() => verifySiteRelease(home, download.replace(mirrorAndroid, mirrorAndroid.replace('/v' + version + '/', '/v' + stale + '/'))), /Gitee mirror/);
});
