
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  HttpError, checkSidecar, describeUploadError, isRetryableUploadError,
  parseGitTag, parseTag, publicResponse, selectAssets, syncMirror, uploadMultipart, uploadTimeoutMsFor,
} from './sync-gitee-release.mjs';

const tag = 'v2.0.5';
const exe = 'StringNote-Setup-2.0.5-x64.exe';
const apk = 'StringNote-Android-2.0.5-arm64.apk';
const digest = 'a'.repeat(64), object = 'b'.repeat(40), commit = 'c'.repeat(40);
const source = { object, commit };
const gh = 'https://github.com/li-songbai/StringNote/releases/download';
const gt = 'https://gitee.com/li-songbai/stringnote/releases/download';
const makeAsset = (name, version = tag) => ({
  name, state: 'uploaded', size: name.endsWith('.sha256') ? 102 : 123, digest: 'sha256:' + digest,
  browser_download_url: gh + '/' + version + '/' + name,
});
const release = (names = [exe, apk, apk + '.sha256', 'latest.json', 'releases.win.json',
  'StringNote-Portable-win-x64-2.0.5.zip', 'StringNote-Install-2.0.5.exe', exe + '.sig'], releaseTag = tag) => ({
  tag_name: releaseTag, draft: false, prerelease: false, published_at: '2026-12-17T12:17:59Z',
  assets: names.map((name) => makeAsset(name, releaseTag)),
});
const byName = (list) => list.map((item) => item.name);
const attachment = (asset, extra = {}) => ({ name: asset.name, size: asset.size,
  browser_download_url: gt + '/' + tag + '/' + asset.name, ...extra });

test('stable upstream package whitelist and exact official file metadata', () => {
  const plan = selectAssets(release(), tag);
  assert.deepEqual(byName(plan), [exe, apk, apk + '.sha256', exe + '.sha256']);
  assert.deepEqual(plan.at(-1).derivedFrom, { name: exe, digest });
  assert.equal(plan.at(-1).contents, digest + '  ' + exe + '\n');
  const actualSidecar = selectAssets(release([exe, exe + '.sha256']), tag);
  assert.deepEqual(byName(actualSidecar), [exe, exe + '.sha256']);
  assert.equal(actualSidecar[1].derivedFrom, undefined);
  const aTag = 'android-v2.0.5';
  assert.deepEqual(byName(selectAssets(release([apk, apk + '.sha256', exe], aTag), aTag)), [apk, apk + '.sha256']);
  const dmg = ['StringNote-macOS-2.0.5-arm64.dmg', 'StringNote-macOS-2.0.5-x86_64.dmg'];
  assert.deepEqual(byName(selectAssets(release([exe, ...dmg]), tag)), [exe, ...dmg, exe + '.sha256']);
  assert.throws(() => selectAssets(release([exe, dmg[0]]), tag), /missing|duplicated/i);
  assert.throws(() => selectAssets(release([exe, exe]), tag), /duplicated/i);
  assert.throws(() => selectAssets(release([exe, apk + '.sha256']), tag), /matching published APK/);
  assert.throws(() => selectAssets({ ...release(), draft: true }, tag), /public and stable/);
  assert.throws(() => selectAssets({ ...release(), prerelease: true }, tag), /public and stable/);
  assert.throws(() => selectAssets({ ...release(), assets: [{ ...makeAsset(exe), browser_download_url: 'https://example.net/fake.exe' }] }, tag), /unverified/i);
  assert.throws(() => selectAssets({ ...release(), assets: [{ ...makeAsset(exe), digest: null }] }, tag), /unverified/i);
  assert.throws(() => selectAssets({ ...release(), assets: [{ ...makeAsset(exe), size: 100_000_001 }] }, tag), /size limit/);
  assert.throws(() => parseTag('macos-v2.0.5'), /stable/);
  assert.throws(() => parseTag('v2.0.5;remove'), /stable/);
  assert.throws(() => parseTag('v2.00.5'), /stable/);
});
test('annotated/lightweight tags and explicit sidecar semantics', () => {
  assert.deepEqual(parseGitTag(object + '\trefs/tags/' + tag + '\n' + commit + '\trefs/tags/' + tag + '^{}', tag), source);
  assert.deepEqual(parseGitTag(commit + '\trefs/tags/' + tag, tag), { object: commit, commit });
  assert.equal(parseGitTag('', tag), null);
  assert.throws(() => parseGitTag(commit + '\trefs/heads/main', tag), /unexpected/i);
  for (const ending of ['\n', '\r\n']) checkSidecar(digest + '  ' + exe + ending, { name: exe, digest });
  assert.throws(() => checkSidecar('b'.repeat(64) + '  ' + exe, { name: exe, digest }), /disagrees/);
  assert.throws(() => checkSidecar(digest + '  ' + '../' + exe, { name: exe, digest }), /disagrees/);
});
test('anonymous redirect chain never forwards authentication or unexpected destinations', async () => {
  const seen = [];
  const response = await publicResponse('GitHub', gh + '/' + tag + '/' + exe, async (url, options) => {
    seen.push(url.hostname);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.headers.Cookie, undefined);
    if (seen.length === 1) return new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/package' } });
    return new Response('asset');
  });
  assert.equal(await response.text(), 'asset');
  assert.deepEqual(seen, ['github.com', 'release-assets.githubusercontent.com']);
  for (const location of ['https://unrelated.example/file', 'https://token@gitee.com/file', 'http://gitee.com/file']) {
    await assert.rejects(() => publicResponse('Gitee', gt + '/' + tag + '/' + exe, async () =>
      new Response(null, { status: 302, headers: { location } })), /unexpected download host/);
  }
});
function emulator({ withTag = true, withRelease = true, names = [], commitOnGitee = commit,
  failContent = '', timeoutAfterUpload = '', badSidecar = false, changeRef = false } = {}) {
  const data = release(), plan = selectAssets(data, tag);
  let mirrorTag = withTag ? { object: commitOnGitee, commit: commitOnGitee } : null;
  let dest = withRelease ? { id: 1, tag_name: tag, prerelease: false } : null;
  const state = names.map((name) => {
    const asset = plan.find((item) => item.name === name);
    return attachment(asset, asset.derivedFrom ? { size: asset.size + 1 } : {}); // valid existing CRLF checksum
  });
  const calls = [];
  return { calls, state, client: {
    upstream: async () => data,
    verifySource: async () => source,
    sourceTag: async () => changeRef ? { ...source, object: 'd'.repeat(40) } : source,
    mirrorTag: async () => mirrorTag,
    mirrorRelease: async () => dest,
    attachments: async () => [...state],
    downloadUpstream: async (asset) => { calls.push('get:' + asset.name); },
    prepareDerived: async (asset) => { calls.push('derive:' + asset.name); },
    readSidecar: async () => (badSidecar ? 'f'.repeat(64) : digest) + ' *' + apk + '\r\n',
    verifyPublic: async (_tag, asset) => {
      calls.push('verify:' + asset.name);
      if (failContent === asset.name) throw new Error('Gitee SHA-256 mismatch');
    },
    pushTag: async (t, oid) => { assert.equal(t, tag); assert.equal(oid, object); mirrorTag = source; calls.push('push-tag'); },
    createRelease: async (t, sha) => {
      assert.equal(t, tag); assert.equal(sha, commit);
      dest = { id: 1, tag_name: tag, prerelease: false }; calls.push('create-release');
    },
    upload: async (id, asset) => {
      assert.equal(id, 1);
      assert.ok(!state.some((item) => item.name === asset.name), 'never replace a file');
      state.push(attachment(asset));
      calls.push('upload:' + asset.name);
      if (timeoutAfterUpload === asset.name) throw new Error('timeout after commit');
    },
  }};
}
const run = (fixture, apply = false) => syncMirror({ tag, apply, client: fixture.client, log() {} });
const writes = (fixture) => fixture.calls.filter((call) => /^(?:push-tag|create-release|upload:)/.test(call));
test('dry run verifies and plans missing files without writing, including entirely new releases', async () => {
  const existing = emulator({ names: [exe, exe + '.sha256'] });
  assert.deepEqual(await run(existing), { dryRun: true, verified: 2, missing: [apk, apk + '.sha256'] });
  assert.deepEqual(writes(existing), []);
  const fresh = emulator({ withTag: false, withRelease: false });
  assert.equal((await run(fresh)).missing.length, 4);
  assert.deepEqual(writes(fresh), []);
});
test('first write transfers exact tag, creates release, uploads once and verifies; rerun is a no-op', async () => {
  const fresh = emulator({ withTag: false, withRelease: false, timeoutAfterUpload: apk });
  assert.equal((await run(fresh, true)).verified, 4);
  assert.deepEqual(writes(fresh), ['push-tag', 'create-release', 'upload:' + exe, 'upload:' + apk,
    'upload:' + apk + '.sha256', 'upload:' + exe + '.sha256']);
  assert.equal(fresh.calls.filter((call) => call.startsWith('verify:')).length, 4);
  fresh.calls.length = 0;
  assert.equal((await run(fresh, true)).verified, 4);
  assert.deepEqual(writes(fresh), []);
});
test('resume a partial release, preserving a previously correct checksum', async () => {
  const partial = emulator({ names: [exe, exe + '.sha256', apk] });
  assert.equal((await run(partial, true)).verified, 4);
  assert.deepEqual(writes(partial), ['upload:' + apk + '.sha256']);
});
test('stale tag, source drift, expected-file duplicates and digest conflicts never mutate', async () => {
  const cases = [
    [emulator({ commitOnGitee: 'd'.repeat(40) }), /different commit/],
    [emulator({ changeRef: true }), /changed during verification/],
    [emulator({ names: [exe, exe] }), /duplicate Gitee attachment/],
    [emulator({ names: [exe], failContent: exe }), /SHA-256 mismatch/],
    [emulator({ badSidecar: true }), /disagrees/],
  ];
  for (const [fixture, pattern] of cases) {
    await assert.rejects(() => run(fixture, true), pattern);
    assert.deepEqual(writes(fixture), []);
  }
});

test('retryable upload errors poll for late confirmation and retry once when still absent', async () => {
  const fixture = emulator({ names: [] });
  let exeAttempts = 0;
  const origUpload = fixture.client.upload;
  fixture.client.upload = async (id, asset) => {
    if (asset.name === exe) {
      exeAttempts++;
      if (exeAttempts === 1) throw Object.assign(new Error('timed out'), { name: 'TimeoutError', code: 'ETIMEDOUT' });
    }
    return origUpload(id, asset);
  };
  const result = await syncMirror({ tag, apply: true, client: fixture.client, log() {}, wait: async () => {} });
  assert.equal(result.verified, 4);
  assert.equal(exeAttempts, 2);
});

test('non-retryable HTTP 4xx upload errors fail immediately with safe HTTP status diagnostic', async () => {
  const fixture = emulator({ names: [] });
  let attempts = 0;
  fixture.client.upload = async () => {
    attempts++;
    throw new HttpError('Gitee', 'release upload', 413);
  };
  await assert.rejects(
    () => syncMirror({ tag, apply: true, client: fixture.client, log() {}, wait: async () => {} }),
    /HTTP 413/,
  );
  assert.equal(attempts, 1);
  assert.equal(describeUploadError(new HttpError('Gitee', 'release upload', 504)), 'HTTP 504');
  assert.equal(describeUploadError(Object.assign(new Error('x'), { code: 'ETIMEDOUT' })), 'timeout');
  assert.equal(describeUploadError(Object.assign(new Error('x'), { code: 'ECONNRESET' })), 'network error (ECONNRESET)');
  assert.equal(isRetryableUploadError(new HttpError('Gitee', 'release upload', 504)), true);
  assert.equal(isRetryableUploadError(new HttpError('Gitee', 'release upload', 429)), true);
  assert.equal(isRetryableUploadError(new HttpError('Gitee', 'release upload', 403)), false);
});

test('uploadMultipart streams exact Content-Length over IPv4 without leaking token in headers or URL', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stringnote-upload-test-'));
  const filePath = join(dir, 'sample.bin');
  await writeFile(filePath, Buffer.from('hello-installer-bytes'));
  try {
    let capturedOptions;
    let capturedBody = Buffer.alloc(0);
    const fakeRequest = (url, options, callback) => {
      assert.equal(url, 'https://gitee.com/api/v5/repos/li-songbai/stringnote/releases/1/attach_files');
      capturedOptions = options;
      const req = new PassThrough();
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        capturedBody = Buffer.concat(chunks);
        const res = new PassThrough();
        res.statusCode = 201;
        callback(res);
        res.end(JSON.stringify({ id: 99, name: 'sample.bin' }));
      });
      return req;
    };
    const result = await uploadMultipart({
      url: 'https://gitee.com/api/v5/repos/li-songbai/stringnote/releases/1/attach_files',
      token: 'secret-token-value',
      filePath,
      fileName: 'sample.bin',
      requestImpl: fakeRequest,
    });
    assert.deepEqual(result, { id: 99, name: 'sample.bin' });
    assert.equal(capturedOptions.family, 4);
    assert.equal(Number(capturedOptions.headers['Content-Length']), capturedBody.length);
    assert.ok(!JSON.stringify(capturedOptions.headers).includes('secret-token-value'));
    assert.ok(capturedBody.toString('utf8').includes('hello-installer-bytes'));
    assert.equal(uploadTimeoutMsFor(1024), 900_000);
    assert.ok(uploadTimeoutMsFor(24_611_100) >= 2_000_000);
    assert.ok(uploadTimeoutMsFor(61_341_358) >= 5_000_000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
