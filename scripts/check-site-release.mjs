import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const repo = 'https://github.com/li-songbai/StringNote/releases';

export function verifySiteRelease(home, download) {
  const versions = [...new Set([
    ...[...home.matchAll(/id="platform-summary">v(\d+\.\d+\.\d+) /g)].map((m) => m[1]),
    ...[...download.matchAll(/<h1>下载弦笺 (\d+\.\d+\.\d+)<\/h1>/g)].map((m) => m[1])
  ])];
  const version = versions[0];
  if (versions.length !== 1 || !home.includes('id="platform-summary">v' + version + ' ') ||
      !download.includes('<h1>下载弦笺 ' + version + '</h1>')) {
    throw new Error('Homepage and download heading must show the same stable version');
  }
  const files = [
    'StringNote-Setup-' + version + '-x64.exe',
    'StringNote-Portable-win-x64-' + version + '.zip',
    'StringNote-Android-' + version + '-arm64.apk',
    'StringNote-macOS-' + version + '-arm64.dmg',
    'StringNote-macOS-' + version + '-x86_64.dmg'
  ];
  const prefix = repo + '/download/v' + version + '/';
  const links = [...download.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  const releaseLinks = links.filter((link) => link.startsWith(repo + '/download/'));
  if (releaseLinks.length !== files.length || files.some((file) => !releaseLinks.includes(prefix + file))) {
    throw new Error('Expected exactly five platform downloads for v' + version);
  }
  const mirrorRepo = 'https://gitee.com/li-songbai/stringnote/releases/download/';
  const mirrorPrefix = mirrorRepo + 'v' + version + '/';
  const mirrorLinks = links.filter((link) => link.startsWith(mirrorRepo));
  const eligible = new Set(files.filter((file) => !file.endsWith('.zip')));
  if (new Set(mirrorLinks).size !== mirrorLinks.length || mirrorLinks.some((link) => {
    const file = link.slice(mirrorPrefix.length);
    return !link.startsWith(mirrorPrefix) || !eligible.has(file) ||
      links.indexOf(link) > links.indexOf(prefix + file);
  })) {
    throw new Error('Gitee mirror entries must be unique, match the version and architecture, and precede the corresponding GitHub fallback');
  }
  const tags = links.filter((link) => link.startsWith(repo + '/tag/'));
  if (tags.length < 3 || tags.some((link) => link !== repo + '/tag/v' + version)) {
    throw new Error('Release notes links must match the download version');
  }
  if (!download.includes('>' + version + ' Beta</span>')) {
    throw new Error('The unnotarized macOS packages must remain marked Beta');
  }
  return version;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const home = readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
  const download = readFileSync(new URL('../docs/download.html', import.meta.url), 'utf8');
  console.log('Official site release links agree: v' + verifySiteRelease(home, download));
}
