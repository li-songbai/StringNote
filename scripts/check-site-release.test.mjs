import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifySiteRelease, verifyPublicDocs } from './check-site-release.mjs';

const liveHome = readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
const liveDownload = readFileSync(new URL('../docs/download.html', import.meta.url), 'utf8');
const version = '2.0.3';
const tag = 'v' + version;
const release = 'https://github.com/li-songbai/StringNote/releases';
const mirror = 'https://gitee.com/li-songbai/stringnote/releases/download';
const link = (url) => '<a href="' + url + '">Package</a>';
const card = (id, beta, files) => '<article class="platform-card" id="' + id + '">' +
  (beta ? '<span class="badge badge-beta">' + version + ' Beta</span>' :
    '<span class="badge">正式版 · ' + version + '</span>') +
  files.map((name) => (name.endsWith('.zip') ? '' : link(mirror + '/' + tag + '/' + name)) +
    link(release + '/download/' + tag + '/' + name)).join('') +
  link(release + '/tag/' + tag) + '</article>';
const home = '<p class="micro" id="platform-summary">v' + version + ' · Windows &amp; Android · macOS Beta</p>';
const download = '<h1>下载弦笺 ' + version + '</h1><p>Windows、Android 与 macOS 统一至 ' + version + '。</p>' +
  card('windows', false, ['StringNote-Setup-' + version + '-x64.exe', 'StringNote-Portable-win-x64-' + version + '.zip']) +
  card('android', false, ['StringNote-Android-' + version + '-arm64.apk']) +
  card('macos', true, ['StringNote-macOS-' + version + '-arm64.dmg', 'StringNote-macOS-' + version + '-x86_64.dmg']);
const stale = '0.0.1';

test('validates deployed page markup and a stable unified fixture', () => {
  assert.ok(verifySiteRelease(liveHome, liveDownload));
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
  const cleanFallback = download.replace(link(mirrorAndroid), '');
  assert.equal(verifySiteRelease(home, cleanFallback), version);
});

test('rejects a stale or misordered Gitee mirror', () => {
  const fallbackFirst = download.replace(mirrorAndroid, '__swap__').replace(githubAndroid, mirrorAndroid).replace('__swap__', githubAndroid);
  assert.throws(() => verifySiteRelease(home, fallbackFirst), /Gitee mirror/);
  assert.throws(() => verifySiteRelease(home, download.replace(mirrorAndroid, mirrorAndroid.replace('/v' + version + '/', '/v' + stale + '/'))), /Gitee mirror/);
});

test('supports an independent Android hotfix without advancing Windows or Mac', () => {
  const android = '9.0.0';
  const summary = 'Windows v' + version + ' · Android v' + android + ' · macOS v' + version + ' Beta';
  const splitHome = home.replace(/(id="platform-summary">)[^<]+/, '$1' + summary);
  const splitDownload = download.replace('<h1>下载弦笺 ' + version + '</h1>', '<h1>下载弦笺</h1>')
    .replace('Windows、Android 与 macOS 统一至 ' + version + '。', '')
    .replace(/<article class="platform-card" id="android">[\s\S]*?<\/article>/, (card) => card
      .replaceAll('/v' + version, '/android-v' + android)
      .replaceAll(version, android));
  assert.equal(verifySiteRelease(splitHome, splitDownload), summary);
  assert.throws(() => verifySiteRelease(home, splitDownload), /split platform release/);
});

test('public docs reject Android version drift and missing Mac Beta labeling', () => {
  const same = 'Windows 2.0.3 · Android 2.0.3 · macOS 2.0.3 Beta';
  assert.doesNotThrow(() => verifyPublicDocs(download, {'README.md': same}));
  assert.throws(() => verifyPublicDocs(download, {'README.md': same.replace('Android 2.0.3', 'Android 2.0.1')}), /Android/);
  assert.throws(() => verifyPublicDocs(download, {'README.md': same.replace(' Beta', '')}), /macOS/);
});
