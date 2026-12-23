
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

const githubRepo = 'li-songbai/StringNote';
const giteeRepo = 'li-songbai/stringnote';
const githubWeb = 'https://github.com/' + githubRepo;
const giteeWeb = 'https://gitee.com/' + giteeRepo;
const ghApi = 'https://api.github.com/repos/' + githubRepo;
const gtApi = 'https://gitee.com/api/v5/repos/' + giteeRepo;
const maxFile = 100_000_000; // Conservative default Gitee attachment cap.
const maxSidecar = 4096;
const minUploadTimeoutMs = 900_000; // Floor: 15 min per upload.
const minUploadBytesPerSec = 12_000; // Cross-border US->Gitee often shapes single TCP flows to ~25-30 KB/s.
const uploadStallTimeoutMs = 90_000; // Abort fast if body upload stalls with zero progress.
const uploadResponseTimeoutMs = 300_000; // Max wait for Gitee response after body finishes sending.
const maxUploadAttempts = 2;
const uploadConfirmDelaysMs = [0, 5_000, 10_000];
const hashPattern = /^[a-f0-9]{64}$/;

export function uploadTimeoutMsFor(fileSize) {
  return Math.max(minUploadTimeoutMs, Math.ceil(fileSize / minUploadBytesPerSec) * 1000);
}
const oidPattern = /^[a-f0-9]{40}$/;
const versionPattern = /^(android-)?v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;
const publicGithubHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const publicGiteeHosts = new Set(['gitee.com', 'foruda.gitee.com']);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class HttpError extends Error {
  constructor(service, operation, status) {
    super(service + ' ' + operation + ' failed (HTTP ' + status + ')');
    this.status = status;
  }
}

export function describeUploadError(error) {
  if (error instanceof HttpError) return 'HTTP ' + error.status;
  const cause = error?.cause ?? error;
  const code = typeof cause?.code === 'string' && /^[A-Z0-9_]+$/.test(cause.code) ? cause.code : '';
  if (error?.name === 'TimeoutError' || code === 'ETIMEDOUT' ||
      code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') {
    return 'timeout';
  }
  if (code) return 'network error (' + code + ')';
  return 'network or service error';
}

export function isRetryableUploadError(error) {
  if (error instanceof HttpError) return error.status === 429 || error.status >= 500;
  return true;
}

export function parseTag(tag) {
  const match = typeof tag === 'string' && tag.length <= 40 && versionPattern.exec(tag);
  if (!match) throw new Error('Use an exact stable vX.Y.Z or android-vX.Y.Z tag.');
  return { tag, version: match[2], androidOnly: Boolean(match[1]) };
}

export function selectAssets(release, tag) {
  const { version, androidOnly } = parseTag(tag);
  if (release?.tag_name !== tag || release.draft !== false || release.prerelease !== false ||
      !Number.isFinite(Date.parse(release.published_at)) || !Array.isArray(release.assets)) {
    throw new Error('The exact upstream GitHub release must already be public and stable.');
  }
  const names = release.assets.map((item) => item?.name);
  const win = 'StringNote-Setup-' + version + '-x64.exe';
  const android = 'StringNote-Android-' + version + '-arm64.apk';
  const mac = ['arm64', 'x86_64'].map((arch) => 'StringNote-macOS-' + version + '-' + arch + '.dmg');
  const required = androidOnly ? [android] : [win, ...(names.includes(android) ? [android] : [])];
  if (!androidOnly && mac.some((name) => names.includes(name))) required.push(...mac);
  if (!androidOnly && !names.includes(android) && names.includes(android + '.sha256')) {
    throw new Error('Upstream Android checksum has no matching published APK.');
  }
  const approved = required.flatMap((name) => [name, ...(names.includes(name + '.sha256') ? [name + '.sha256'] : [])]);
  const assets = approved.map((name) => {
    const matches = release.assets.filter((item) => item?.name === name);
    if (matches.length !== 1) throw new Error('Missing or duplicated exact upstream asset: ' + name);
    const item = matches[0];
    const expectedUrl = githubWeb + '/releases/download/' + tag + '/' + name;
    const digest = typeof item.digest === 'string' && item.digest.startsWith('sha256:') ? item.digest.slice(7) : '';
    if (item.state !== 'uploaded' || item.browser_download_url !== expectedUrl || !hashPattern.test(digest) ||
        !Number.isSafeInteger(item.size) || item.size < 1) throw new Error('Unverified GitHub asset metadata: ' + name);
    if (item.size > (name.endsWith('.sha256') ? maxSidecar : maxFile)) {
      throw new Error('Gitee size limit exceeded by ' + name + '; keep GitHub available, do not delete older files.');
    }
    return { name, url: expectedUrl, digest, size: item.size };
  });
  if (!androidOnly && !approved.includes(win + ".sha256")) {
    const binary = assets.find((asset) => asset.name === win);
    const contents = binary.digest + "  " + binary.name + "\n";
    assets.push({ name: win + ".sha256", derivedFrom: { name: binary.name, digest: binary.digest }, contents,
      size: Buffer.byteLength(contents), digest: createHash("sha256").update(contents).digest("hex") });
  }
  return assets;
}

// Upstream checksums are copied byte-for-byte; the one optional derived
// Windows checksum conveys the independently verified GitHub installer digest.
export function checkSidecar(contents, asset) {
  const lines = contents.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const match = lines.length === 1 && /^([a-fA-F0-9]{64})(?:[ \t]+\*?([A-Za-z0-9._-]+))?$/.exec(lines[0]);
  if (!match || match[1].toLowerCase() !== asset.digest || (match[2] && match[2] !== asset.name)) {
    throw new Error('Upstream SHA-256 file disagrees with the verified bytes for ' + asset.name);
  }
}

function sameCommit(tag, source, mirror) {
  if (mirror && mirror.commit !== source.commit) throw new Error('Gitee tag ' + tag + ' points to a different commit; never force or replace it.');
}

function existingAttachments(record, attachments, assets, tag) {
  if (!record) return new Set();
  if (record.tag_name !== tag || record.prerelease !== false || !Number.isSafeInteger(record.id) || record.id < 1) {
    throw new Error('Gitee release metadata does not match the stable tag.');
  }
  if (!Array.isArray(attachments) || attachments.some((item) => typeof item?.name !== 'string')) {
    throw new Error('Gitee attachments could not be listed safely.');
  }
  const present = new Set();
  for (const asset of assets) {
    const matched = attachments.filter((item) => item.name === asset.name);
    if (!matched.length) continue;
    if (matched.length !== 1 || (asset.derivedFrom
      ? !Number.isSafeInteger(matched[0].size) || matched[0].size < 1 || matched[0].size > maxSidecar
      : matched[0].size !== asset.size) ||
        matched[0].browser_download_url !== giteeWeb + '/releases/download/' + tag + '/' + asset.name) {
      throw new Error('Unexpected or duplicate Gitee attachment: ' + asset.name + '; not replaced.');
    }
    present.add(asset.name);
  }
  return present;
}

export async function syncMirror({ tag, apply = false, client, log = console.log, wait = pause }) {
  parseTag(tag);
  const upstream = await client.upstream(tag);
  const assets = selectAssets(upstream, tag);
  const ref = await client.verifySource(tag);
  let mirrorTag = await client.mirrorTag(tag);
  sameCommit(tag, ref, mirrorTag);
  let release = await client.mirrorRelease(tag);
  if (release && !mirrorTag) throw new Error('Existing Gitee release has no verifiable public tag.');
  const readAttachments = async () => release ? client.attachments(release.id) : [];
  const originalAttachments = await readAttachments();
  const present = existingAttachments(release, originalAttachments, assets, tag);
  for (const asset of assets) {
    if (asset.derivedFrom) await client.prepareDerived(asset);
    else await client.downloadUpstream(asset);
  }
  for (const sidecar of assets.filter((asset) => !asset.derivedFrom && asset.name.endsWith('.sha256'))) {
    checkSidecar(await client.readSidecar(sidecar), assets.find((asset) => asset.name + '.sha256' === sidecar.name));
  }
  for (const asset of assets) if (present.has(asset.name)) await client.verifyPublic(tag, asset);
  log(tag + ' commit ' + ref.commit + ': ' + present.size + '/' + assets.length + ' matching Gitee attachments.');
  for (const asset of assets) log((present.has(asset.name) ? 'verified ' : 'missing  ') + asset.name +
    (asset.derivedFrom ? ' (installer SHA-256 ' + asset.derivedFrom.digest + ')' : ' sha256:' + asset.digest));
  const missing = assets.filter(({ name }) => !present.has(name));
  if (!apply) return { verified: present.size, missing: missing.map((item) => item.name), dryRun: true };
  if (release && !missing.length) return { verified: present.size, missing: [], dryRun: false };

  // Re-read for immutability and to detect a tag/release moved during a download.
  const currentRef = await client.sourceTag(tag);
  if (currentRef?.object !== ref.object || currentRef.commit !== ref.commit ||
      JSON.stringify(selectAssets(await client.upstream(tag), tag)) !== JSON.stringify(assets)) {
    throw new Error('GitHub tag or release assets changed during verification; no destination writes.');
  }
  mirrorTag = await client.mirrorTag(tag);
  sameCommit(tag, ref, mirrorTag);
  if (!mirrorTag) {
    try { await client.pushTag(tag, ref.object); }
    catch (error) {
      mirrorTag = await client.mirrorTag(tag);
      if (!mirrorTag) throw error;
    }
    mirrorTag ??= await client.mirrorTag(tag);
    if (!mirrorTag) throw new Error('Gitee tag not anonymously visible after upload; rerun.');
    sameCommit(tag, ref, mirrorTag);
  }
  release = await client.mirrorRelease(tag);
  if (!release) {
    try { await client.createRelease(tag, ref.commit); }
    catch {
      // A transport failure may occur after the server commits the write.
      // Probe once; never blindly repeat a POST.
      release = await client.mirrorRelease(tag);
      if (!release) throw new Error('Gitee release creation not confirmed; check repository access/quota and rerun.');
    }
    release ??= await client.mirrorRelease(tag);
    if (!release) throw new Error('New Gitee release not anonymously visible; rerun.');
  }
  for (const asset of missing) {
    let visible = existingAttachments(release, await readAttachments(), assets, tag);
    let lastError = null;
    for (let attempt = 1; attempt <= maxUploadAttempts && !visible.has(asset.name); attempt++) {
      const startedAt = Date.now();
      log('uploading ' + asset.name + ' (' + asset.size + ' bytes, attempt ' + attempt + '/' + maxUploadAttempts + ')');
      try {
        await client.upload(release.id, asset);
        log('uploaded ' + asset.name + ' in ' + Math.round((Date.now() - startedAt) / 1000) + 's');
        visible = existingAttachments(release, await readAttachments(), assets, tag);
        break;
      } catch (error) {
        lastError = error;
        const elapsed = Math.round((Date.now() - startedAt) / 1000);
        log('upload attempt ' + attempt + ' for ' + asset.name + ' failed after ' + elapsed + 's: ' + describeUploadError(error));
        // A transport failure or timeout may occur right as Gitee finishes committing the file.
        for (const delay of uploadConfirmDelaysMs) {
          if (delay > 0) await wait(delay);
          visible = existingAttachments(release, await readAttachments(), assets, tag);
          if (visible.has(asset.name)) break;
        }
        if (visible.has(asset.name)) break;
        if (!isRetryableUploadError(error) || attempt === maxUploadAttempts) {
          throw new Error('Gitee upload not confirmed for ' + asset.name + ' (' + describeUploadError(error) + '); check quotas or permissions, then rerun.');
        }
        await wait(5_000);
        visible = existingAttachments(release, await readAttachments(), assets, tag);
      }
    }
    // A successful POST is not proof of a usable anonymous download.
    if (!visible.has(asset.name)) {
      const detail = lastError ? ' (' + describeUploadError(lastError) + ')' : '';
      throw new Error('Gitee attachment is not anonymously visible yet: ' + asset.name + detail + '; rerun.');
    }
    await client.verifyPublic(tag, asset);
    log('verified after sync ' + asset.name);
  }
  if (existingAttachments(release, await readAttachments(), assets, tag).size !== assets.length) {
    throw new Error("Gitee release is still missing an expected attachment; rerun.");
  }
  const finalTag = await client.mirrorTag(tag);
  if (!finalTag) throw new Error('Gitee tag disappeared during verification.');
  sameCommit(tag, ref, finalTag);
  return { verified: assets.length, missing: [], dryRun: false };
}

const safeService = (what, err) => new Error(what + (err instanceof HttpError ? ': HTTP ' + err.status : ': network or service error'));

export function allowedPublicUrl(service, url) {
  const allowed = service === 'GitHub' ? publicGithubHosts : publicGiteeHosts;
  return url.protocol === 'https:' && !url.username && !url.password && !url.port && allowed.has(url.hostname);
}

// Bounded, credential-free redirects. Only allow the observed release hosts.
export async function publicResponse(service, initial, fetchImpl = fetch) {
  let url = new URL(initial);
  for (let count = 0; count <= 6; count++) {
    if (!allowedPublicUrl(service, url)) throw new Error(service + ' returned an unexpected download host.');
    let response;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        response = await fetchImpl(url, {
          method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(180_000),
          headers: { Accept: 'application/octet-stream', 'User-Agent': 'StringNote-Release-Mirror' },
        });
        if (attempt === 2 || (response.status < 500 && response.status !== 429)) break;
        await response.body?.cancel();
      } catch (error) { if (attempt === 2) throw error; }
      await pause((attempt + 1) * 1000);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error(service + ' returned an empty download redirect.');
      url = new URL(location, url);
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new HttpError(service, 'anonymous download', response.status);
    }
    return response;
  }
  throw new Error(service + ' exceeded the redirect limit.');
}
async function downloadedSidecar(url, asset) {
  const response = await publicResponse('Gitee', url).catch((err) => { throw safeService('Gitee download ' + asset.name, err); });
  const chunks = [];
  let count = 0;
  try {
    for await (const chunk of response.body) {
      count += chunk.byteLength;
      if (count > maxSidecar) throw new Error('size exceeded');
      chunks.push(Buffer.from(chunk));
    }
  } catch { throw new Error('Gitee could not read a valid small checksum file: ' + asset.name); }
  return Buffer.concat(chunks).toString('utf8');
}

async function verifiedFile(service, url, asset, file) {
  const response = await publicResponse(service, url).catch((err) => { throw safeService(service + ' download ' + asset.name, err); });
  let size = 0;
  let actualDigest;
  const sha = createHash('sha256');
  const meter = new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      if (size > asset.size) { done(new Error('size exceeded')); return; }
      sha.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(file, { flags: 'w', mode: 0o600 }));
    actualDigest = sha.digest('hex');
  } catch { throw new Error(service + ' could not read the expected bytes for ' + asset.name); }
  if (size !== asset.size || actualDigest !== asset.digest) {
    throw new Error(service + ' size/SHA-256 mismatch for ' + asset.name + '; never replace the destination.');
  }
}

// Streaming multipart/form-data over node:https avoids undici's 300s headersTimeout,
// streams directly from disk with an exact Content-Length, and forces IPv4 to avoid
// cross-border IPv6 stalls while keeping credentials out of URLs, argv, and logs.
export async function uploadMultipart({
  url, token, filePath, fileName,
  timeoutMs,
  stallTimeoutMs = uploadStallTimeoutMs,
  responseTimeoutMs = uploadResponseTimeoutMs,
  requestImpl = httpsRequest,
  log = () => {},
}) {
  if (/["\r\n]/.test(fileName)) throw new Error('Invalid upload filename.');
  const { size: fileSize } = await stat(filePath);
  const effectiveTimeoutMs = timeoutMs ?? uploadTimeoutMsFor(fileSize);
  const boundary = '----StringNoteMirror' + randomBytes(16).toString('hex');
  const preamble = Buffer.from(
    '--' + boundary + '\r\n' +
    'Content-Disposition: form-data; name="access_token"\r\n\r\n' +
    token + '\r\n' +
    '--' + boundary + '\r\n' +
    'Content-Disposition: form-data; name="file"; filename="' + fileName + '"\r\n' +
    'Content-Type: application/octet-stream\r\n\r\n',
    'utf8',
  );
  const epilogue = Buffer.from('\r\n--' + boundary + '--\r\n', 'utf8');
  const contentLength = preamble.length + fileSize + epilogue.length;

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let fileStream = null;
    let phase = 'connecting';
    let sentBytes = 0;
    let nextMilestone = 25;
    let stallTimer = null;
    let responseTimer = null;
    const startedAt = Date.now();
    const elapsedSec = () => ((Date.now() - startedAt) / 1000).toFixed(1);
    const clearTimers = () => {
      clearTimeout(overallTimer);
      clearTimeout(stallTimer);
      clearTimeout(responseTimer);
    };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimers();
      if (fileStream && !fileStream.destroyed) fileStream.destroy();
      fn(value);
    };
    const failTimeout = (label) => {
      const err = Object.assign(new Error(label), { name: 'TimeoutError', code: 'ETIMEDOUT' });
      log('upload ' + fileName + ' ' + label + ' at ' + elapsedSec() + 's (phase=' + phase + ', sent=' + sentBytes + '/' + fileSize + ')');
      req.destroy(err);
      finish(rejectPromise, err);
    };
    const bumpStall = () => {
      clearTimeout(stallTimer);
      if (settled || phase === 'awaiting-response' || phase === 'reading-response') return;
      stallTimer = setTimeout(() => failTimeout('write stall timeout'), stallTimeoutMs);
    };

    const req = requestImpl(url, {
      method: 'POST',
      family: 4,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'StringNote-Release-Mirror',
        'Content-Type': 'multipart/form-data; boundary=' + boundary,
        'Content-Length': String(contentLength),
      },
    }, (res) => {
      phase = 'reading-response';
      clearTimeout(stallTimer);
      clearTimeout(responseTimer);
      const status = res.statusCode ?? 0;
      log('upload ' + fileName + ' received HTTP ' + status + ' at ' + elapsedSec() + 's');
      if (status >= 300 && status < 400) {
        res.resume();
        finish(rejectPromise, new HttpError('Gitee', 'release upload redirect', status));
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        finish(rejectPromise, new HttpError('Gitee', 'release upload', status));
        return;
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > 4_000_000) {
          res.destroy();
          finish(rejectPromise, new Error('metadata too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', (err) => finish(rejectPromise, err));
      res.on('end', () => {
        try { finish(resolvePromise, JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { finish(rejectPromise, new Error('invalid json response')); }
      });
    });

    const overallTimer = setTimeout(() => failTimeout('overall timeout'), effectiveTimeoutMs);
    bumpStall();

    req.on('socket', (socket) => {
      socket.on('connect', () => {
        phase = 'sending-body';
        log('upload ' + fileName + ' TCP connected at ' + elapsedSec() + 's');
        bumpStall();
      });
    });
    req.on('drain', () => bumpStall());
    req.on('finish', () => {
      if (settled) return;
      phase = 'awaiting-response';
      clearTimeout(stallTimer);
      const sec = Math.max((Date.now() - startedAt) / 1000, 0.1);
      const kbps = Math.round(fileSize / 1024 / sec);
      log('upload ' + fileName + ' body flushed in ' + sec.toFixed(1) + 's (~' + kbps + ' KB/s); awaiting Gitee response');
      responseTimer = setTimeout(() => failTimeout('response header timeout'), responseTimeoutMs);
    });
    req.on('error', (err) => finish(rejectPromise, err));

    req.write(preamble);
    fileStream = createReadStream(filePath);
    fileStream.on('data', (chunk) => {
      sentBytes += chunk.length;
      bumpStall();
      if (fileSize >= 1_000_000) {
        const pct = Math.floor((sentBytes * 100) / fileSize);
        while (nextMilestone <= 100 && pct >= nextMilestone) {
          const sec = Math.max((Date.now() - startedAt) / 1000, 0.1);
          log('upload ' + fileName + ' ' + nextMilestone + '% (' + Math.round(sentBytes / 1024 / sec) + ' KB/s at ' + sec.toFixed(1) + 's)');
          nextMilestone += 25;
        }
      }
    });
    fileStream.on('error', (err) => {
      req.destroy(err);
      finish(rejectPromise, err);
    });
    fileStream.on('end', () => {
      if (!settled) {
        req.write(epilogue);
        req.end();
      }
    });
    fileStream.pipe(req, { end: false });
  });
}

async function api(service, endpoint, { body, token, absent = false } = {}) {
  const destination = service === 'GitHub' ? ghApi : gtApi;
  const headers = { Accept: 'application/json', 'User-Agent': 'StringNote-Release-Mirror' };
  if (service === 'GitHub' && token) headers.Authorization = 'Bearer ' + token;
  for (let attempt = 0; attempt < (body ? 1 : 3); attempt++) {
    try {
      const response = await fetch(destination + endpoint, {
        method: body ? 'POST' : 'GET', body, headers, redirect: 'error',
        signal: AbortSignal.timeout(body ? 240_000 : 25_000),
      });
      if (absent && response.status === 404) { await response.body?.cancel(); return null; }
      if (!response.ok) { await response.body?.cancel(); throw new HttpError(service, 'release API', response.status); }
      const result = await response.text();
      if (result.length > 4_000_000) throw new Error('metadata too large');
      return JSON.parse(result);
    } catch (error) {
      if (body || attempt === 2 || (error instanceof HttpError && error.status < 500 && error.status !== 429)) {
        throw safeService(service + ' release API', error);
      }
      await pause((attempt + 1) * 1000);
    }
  }
}

function git(cwd, args, extra = {}) {
  // Clear trace and helper overrides that could log or persist authorization.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(?:GIT_|GITEE_|GH_TOKEN|MIRROR_GIT_)/i.test(name)));
  try {
    return execFileSync('git', ['-c', 'credential.helper=', '-c', 'http.followRedirects=false', ...args], {
      cwd, env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, 'no-global-config'), ...extra },
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000,
    }).trim();
  } catch { throw new Error('Git ' + args[0] + ' failed. Check network, upstream/main lineage or destination tag-write access.'); }
}
export function parseGitTag(output, tag) {
  const base = 'refs/tags/' + parseTag(tag).tag;
  const rows = output ? output.split(/\r?\n/).map((line) => line.split('\t')) : [];
  if (!rows.length) return null;
  if (rows.some(([oid, name]) => !oidPattern.test(oid) || (name !== base && name !== base + '^{}')) ||
      rows.filter(([, name]) => name === base).length !== 1 || rows.length > 2) throw new Error('Unexpected Git tag reference.');
  const object = rows.find(([, name]) => name === base)[0];
  const commit = rows.find(([, name]) => name === base + '^{}')?.[0] ?? object;
  return { object, commit };
}

function buildClient(work, username, credential, githubToken) {
  const stage = (asset) => join(work, 'upstream-' + asset.name);
  const tagRef = (tag) => 'refs/tags/' + parseTag(tag).tag;
  const sourceTag = (tag) => parseGitTag(git(work, ['ls-remote', '--tags', githubWeb + '.git', tagRef(tag), tagRef(tag) + '^{}']), tag);
  const mirrorTag = (tag) => parseGitTag(git(work, ['ls-remote', '--tags', giteeWeb + '.git', tagRef(tag), tagRef(tag) + '^{}']), tag);
  git(work, ['init', '--quiet']);
  return {
    upstream: (tag) => api('GitHub', '/releases/tags/' + tag, { token: githubToken }),
    sourceTag,
    mirrorTag,
    async verifySource(tag) {
      const ref = sourceTag(tag);
      if (!ref) throw new Error('GitHub advertised no matching tag.');
      // Use complete provenance even if called from a shallow checkout.
      git(work, ['fetch', '--quiet', '--no-tags', githubWeb + '.git', 'refs/heads/main']);
      const main = git(work, ['rev-parse', 'FETCH_HEAD^{commit}']);
      git(work, ['fetch', '--quiet', '--no-tags', githubWeb + '.git', tagRef(tag)]);
      if (git(work, ['rev-parse', 'FETCH_HEAD']) !== ref.object || git(work, ['rev-parse', 'FETCH_HEAD^{commit}']) !== ref.commit) {
        throw new Error('GitHub tag changed during fetch.');
      }
      git(work, ['merge-base', '--is-ancestor', ref.commit, main]);
      let config;
      try { config = JSON.parse(git(work, ['show', ref.commit + ':app/Xianpu.Tauri/src-tauri/tauri.conf.json'])); }
      catch { throw new Error('The tag does not contain a valid StringNote build configuration.'); }
      const requested = parseTag(tag);
      if (config.version !== requested.version) throw new Error('Upstream tag does not match the StringNote build version.');
      return ref;
    },
    mirrorRelease: (tag) => api('Gitee', '/releases/tags/' + tag, { absent: true }),
    attachments: (id) => api('Gitee', '/releases/' + id + '/attach_files'),
    downloadUpstream: (asset) => verifiedFile('GitHub', asset.url, asset, stage(asset)),
    readSidecar: (asset) => readFile(stage(asset), 'utf8'),
    prepareDerived: (asset) => writeFile(stage(asset), asset.contents, { mode: 0o600 }),
    async verifyPublic(tag, asset) {
      const url = giteeWeb + '/releases/download/' + tag + '/' + asset.name;
      if (asset.derivedFrom) checkSidecar(await downloadedSidecar(url, asset), asset.derivedFrom);
      else await verifiedFile('Gitee', url, asset, join(work, 'mirror-check'));
    },
    async pushTag(tag, object) {
      if (!oidPattern.test(object)) throw new Error('Refusing to push an invalid Git object.');
      if (process.platform === 'win32') throw new Error('Run write mode from the Linux Actions workflow.');
      const askpass = join(work, 'gitee-askpass');
      // No token in a config, command line, URL or file.
      await writeFile(askpass, '#!/bin/sh\ncase "$1" in\n  Username*) printf "%s\\n" "$MIRROR_GIT_USERNAME";;\n  Password*) printf "%s\\n" "$MIRROR_GIT_TOKEN";;\n  *) exit 1;;\nesac\n', { mode: 0o700 });
      git(work, ['push', '--porcelain', giteeWeb + '.git', object + ':' + tagRef(tag)], {
        GIT_ASKPASS: askpass, MIRROR_GIT_USERNAME: username, MIRROR_GIT_TOKEN: credential, LC_ALL: 'C',
      });
    },
    createRelease(tag, commit) {
      // Do not transplant arbitrary release HTML/links; identify the authoritative notes.
      const body = new URLSearchParams({
        access_token: credential, tag_name: tag, target_commitish: commit, name: 'StringNote ' + tag,
        body: 'GitHub 正式发行的镜像。发行说明和应用内更新请见：' + githubWeb + '/releases/tag/' + tag,
        prerelease: 'false',
      });
      return api('Gitee', '/releases', { body });
    },
    async upload(id, asset) {
      return uploadMultipart({
        url: gtApi + '/releases/' + id + '/attach_files',
        token: credential,
        filePath: stage(asset),
        fileName: asset.name,
        log: console.log,
      });
    },
  };
}

async function main(args) {
  const apply = args.includes('--apply');
  const clean = args.filter((arg) => arg !== '--apply');
  if (args.length - clean.length > 1 || !(clean.length === 1 && clean[0] === '--latest' ||
      clean.length === 2 && clean[0] === '--tag')) throw new Error('Usage: node scripts/sync-gitee-release.mjs (--tag vX.Y.Z|--latest) [--apply]');
  if (apply && (process.platform !== 'linux' || process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY !== githubRepo)) {
    throw new Error('Write mode is available only in the trusted StringNote GitHub Actions workflow.');
  }
  const credential = apply ? process.env.GITEE_RELEASE_TOKEN : '';
  const username = apply ? (process.env.GITEE_MIRROR_USERNAME || giteeRepo.split('/')[0]) : '';
  if (apply && (!credential || !username || !/^[A-Za-z0-9_.-]+$/.test(username))) {
    throw new Error('Write mode requires GitHub Actions secret GITEE_RELEASE_TOKEN and a valid Gitee username.');
  }
  const githubToken = process.env.GH_TOKEN;
  const tag = clean[0] === '--latest' ? (await api('GitHub', '/releases/latest', { token: githubToken })).tag_name : clean[1];
  if (clean[0] === '--latest' && !tag?.startsWith('v')) throw new Error('GitHub Latest is not the Windows stable release.');
  const work = await mkdtemp(join(tmpdir(), 'stringnote-release-mirror-'));
  try {
    const result = await syncMirror({ tag, apply, client: buildClient(work, username, credential, githubToken) });
    console.log((apply ? 'Mirror complete. ' : 'Read-only dry run; no destination writes. ') +
      'Verified ' + result.verified + ', missing ' + result.missing.length + '.');
  } finally {
    if (dirname(resolve(work)) === resolve(tmpdir()) && basename(work).startsWith("stringnote-release-mirror-")) {
      await rm(work, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Custom errors contain only trusted fixed names and codes, never HTTP
  // payloads, redirect queries or credential-bearing stderr.
  await main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
