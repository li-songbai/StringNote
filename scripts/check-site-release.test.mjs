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
  assert.throws(() => verifySiteRelease(home, download.replace('StringNote-Android-' + version, 'StringNote-Android-' + stale)), /five platform downloads/);
  assert.throws(() => verifySiteRelease(home, download.replace('-x86_64.dmg', '-arm64.dmg')), /five platform downloads/);
});

test('rejects a stale release-notes link and a missing Beta label', () => {
  assert.throws(() => verifySiteRelease(home, download.replace('/releases/tag/v' + version, '/releases/tag/v' + stale)), /notes links/);
  assert.throws(() => verifySiteRelease(home, download.replace(version + ' Beta</span>', version + '</span>')), /Beta/);
});
