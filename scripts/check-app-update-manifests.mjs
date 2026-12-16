import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const origin = 'https://github.com/li-songbai/StringNote/releases/download/';
const packageId = 'app.stringnote.desktop';
const shaPattern = /^[a-f0-9]{64}$/;
const versionPattern = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
const architectures = ['arm64', 'x86_64'];

function candidateUrls(platform, version, architecture) {
  const name = platform === 'android'
    ? 'StringNote-Android-' + version + '-arm64.apk'
    : 'StringNote-macOS-' + version + '-' + architecture + '.dmg';
  return ['v', platform + '-v'].map((tag) => origin + tag + version + '/' + name);
}

function checkAsset(platform, version, architecture, asset) {
  if (typeof asset?.sha256 !== 'string' || !shaPattern.test(asset.sha256) ||
      !candidateUrls(platform, version, architecture).includes(asset?.url)) {
    throw new Error('Invalid official ' + platform + ' ' + architecture + ' artifact URL or SHA-256');
  }
}

export function checkUpdateManifest(platform, info) {
  if (info?.schemaVersion !== 1 || typeof info?.version !== 'string' || !versionPattern.test(info.version)) {
    throw new Error('Invalid update schema or version');
  }
  if (platform === 'android') {
    if (info.channel !== 'stable' || info.packageId !== packageId || info.architecture !== 'arm64' ||
        !Number.isSafeInteger(info.versionCode) || info.versionCode < 1 || info.versionCode > 2100000000) {
      throw new Error('Invalid Android stable identity, architecture or versionCode');
    }
    checkAsset(platform, info.version, 'arm64', info);
  } else if (platform === 'macos') {
    if (info.channel !== 'beta' || !info.assets || Object.keys(info.assets).length !== architectures.length) {
      throw new Error('macOS Beta requires both architectures');
    }
    for (const architecture of architectures) checkAsset(platform, info.version, architecture, info.assets[architecture]);
    const tagOf = (asset) => asset.url.slice(origin.length).split('/')[0];
    if (tagOf(info.assets.arm64) !== tagOf(info.assets.x86_64)) {
      throw new Error('Both macOS Beta assets must share one release tag');
    }
  } else {
    throw new Error('Unknown update platform');
  }
  return info;
}

function readManifest(platform) {
  return JSON.parse(readFileSync(new URL('../docs/updates/' + platform + '.json', import.meta.url), 'utf8'));
}

export function readPublishedManifest(platform) {
  return checkUpdateManifest(platform, readManifest(platform));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const android = readPublishedManifest('android');
  const macos = readPublishedManifest('macos');
  const download = readFileSync(new URL('../docs/download.html', import.meta.url), 'utf8');
  for (const url of [android.url, macos.assets.arm64.url, macos.assets.x86_64.url]) {
    if (!download.includes('href="' + url + '"')) throw new Error('Update channel and website download disagree: ' + url);
  }
  console.log('Official app update manifests: Android stable ' + android.version + ' (' + android.versionCode + '), macOS dual-architecture Beta ' + macos.version);
}
