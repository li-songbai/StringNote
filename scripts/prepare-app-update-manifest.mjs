import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkUpdateManifest, readPublishedManifest } from './check-app-update-manifests.mjs';

export function generateUpdateManifest(platform, release, versionCode) {
  const match = typeof release?.tag_name === 'string' &&
    /^(?:(android|macos)-)?v((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))$/.exec(release.tag_name);
  if (!match || (match[1] && match[1] !== platform) || release.draft !== false ||
      release.prerelease !== (platform === 'macos' && match[1] === 'macos') ||
      typeof release.published_at !== 'string' || !Number.isFinite(Date.parse(release.published_at)) ||
      !Array.isArray(release.assets)) {
    throw new Error('Expected the published GitHub release for the requested platform and channel');
  }
  const version = match[2];
  function asset(name) {
    const matches = release.assets.filter((entry) => entry?.name === name);
    const entry = matches[0];
    if (matches.length !== 1 || entry.state !== 'uploaded' || !(entry.size > 0) ||
        typeof entry.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(entry.digest)) {
      throw new Error('Missing or unverified GitHub asset: ' + name);
    }
    const url = 'https://github.com/li-songbai/StringNote/releases/download/' + release.tag_name + '/' + name;
    if (entry.browser_download_url !== url) {
      throw new Error('Asset does not match the confirmed GitHub release: ' + name);
    }
    return { url, sha256: entry.digest.slice(7) };
  }
  const common = { schemaVersion: 1, channel: platform === 'android' ? 'stable' : 'beta', version };
  if (platform === 'android') {
    return checkUpdateManifest(platform, {
      ...common, packageId: 'app.stringnote.desktop', versionCode, architecture: 'arm64',
      ...asset('StringNote-Android-' + version + '-arm64.apk'),
    });
  }
  if (platform === 'macos') {
    return checkUpdateManifest(platform, {
      ...common, assets: {
        arm64: asset('StringNote-macOS-' + version + '-arm64.dmg'),
        x86_64: asset('StringNote-macOS-' + version + '-x86_64.dmg'),
      },
    });
  }
  throw new Error('Unknown update platform');
}

export function requireForwardUpdate(platform, previous, next) {
  const current = previous.version.split('.').map(BigInt);
  const target = next.version.split('.').map(BigInt);
  const difference = target.map((value, i) => value - current[i]).find((value) => value !== 0n) ?? 0n;
  if (difference < 0n || (platform === 'android' && next.versionCode < previous.versionCode) ||
      (platform === 'android' && difference > 0n && next.versionCode === previous.versionCode)) {
    throw new Error('The published version or Android build number may not go backwards or be reused for a newer version');
  }
  if (difference === 0n) {
    const sameAsset = (a, b) => a.url === b.url && a.sha256 === b.sha256;
    const same = platform === 'android'
      ? next.versionCode === previous.versionCode && sameAsset(next, previous)
      : ['arm64', 'x86_64'].every((arch) => sameAsset(next.assets[arch], previous.assets[arch]));
    if (!same) throw new Error('Do not replace an already published version or package');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , platform, releaseFile, rawCode] = process.argv;
  if (!releaseFile || !['android', 'macos'].includes(platform) ||
      (platform === 'android' ? !/^[1-9][0-9]*$/.test(rawCode ?? '') : rawCode !== undefined)) {
    throw new Error('Usage: node scripts/prepare-app-update-manifest.mjs android|macos <release.json> [verified Android versionCode]');
  }
  const result = generateUpdateManifest(platform, JSON.parse(readFileSync(releaseFile, 'utf8')), Number(rawCode));
  requireForwardUpdate(platform, readPublishedManifest(platform), result);
  console.log(JSON.stringify(result, null, 2));
}
